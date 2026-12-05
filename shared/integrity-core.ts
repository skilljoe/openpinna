// Integrity check core, shared by the long-running worker (services/integrity-worker) and the
// API's immediate check (POST /api/evidence/verify, in api/_lib/routes.ts): re-hash a stored object, record the result.
// No I/O library is imported here; callers supply the database and storage, tests supply fakes. The worker trusts nothing the uploader sent: it reads the object from storage
// itself and lets the database compare hashes and sizes (worker.record_integrity_result).

import { createHash } from "node:crypto";

export type Job = {
  job_id: string;
  evidence_id: string;
  storage_bucket: string;
  storage_key: string;
  expected_sha256: string;
  expected_size: number | string | null;
  attempts: number;
};

export type Outcome = "verified" | "mismatch" | "failed" | "verifying" | "uploading" | "cancelled";

export interface Db {
  claim(): Promise<Job | null>;
  record(jobId: string, sha256: string | null, size: number | null, versionId: string | null, error: string | null): Promise<Outcome>;
  release?(jobId: string): Promise<void>;
}

// Raised when a caller's time budget runs out mid-file. The job is handed back, not failed.
export class OutOfTime extends Error {
  constructor() { super("Time budget used up before the whole file was read"); this.name = "OutOfTime"; }
}

export type StoredObject = { body: AsyncIterable<Uint8Array>; versionId: string | null; etag: string | null };
export interface ObjectStore {
  open(bucket: string, key: string): Promise<StoredObject>;
}

export type Log = (event: string, fields: Record<string, unknown>) => void;

export async function hashStream(body: AsyncIterable<Uint8Array>, deadline?: number): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of body) {
    if (deadline !== undefined && Date.now() > deadline) throw new OutOfTime();
    hash.update(chunk);
    size += chunk.byteLength;
  }
  return { sha256: hash.digest("hex"), size };
}

// The identity of the exact bytes that were hashed: the storage version when the store keeps
// versions (AWS S3 with versioning or Object Lock), otherwise its ETag, marked as such.
export function versionLabel(obj: Pick<StoredObject, "versionId" | "etag">): string | null {
  if (obj.versionId && obj.versionId !== "null") return obj.versionId;
  if (obj.etag) return `etag:${obj.etag.replace(/"/g, "")}`;
  return null;
}

export async function processOne(db: Db, store: ObjectStore, opts: { bucket: string; log: Log }): Promise<boolean> {
  const job = await db.claim();
  if (!job) return false;
  await processJob(db, store, job, opts);
  return true;
}

// Checks one claimed job. Returns the recorded outcome, or null when the time budget ran out
// and the job was handed back to the queue for the worker.
export async function processJob(db: Db, store: ObjectStore, job: Job, opts: { bucket: string; log: Log; deadline?: number }): Promise<Outcome | null> {
  const started = Date.now();
  try {
    if (job.storage_bucket !== opts.bucket) {
      throw new Error(`Evidence is in bucket "${job.storage_bucket}" but this worker reads "${opts.bucket}"`);
    }
    const obj = await store.open(job.storage_bucket, job.storage_key);
    const { sha256, size } = await hashStream(obj.body, opts.deadline);
    const outcome = await db.record(job.job_id, sha256, size, versionLabel(obj), null);
    opts.log("integrity_checked", { evidence: job.evidence_id, outcome, bytes: size, ms: Date.now() - started });
    return outcome;
  } catch (error) {
    if (error instanceof OutOfTime && db.release) {
      await db.release(job.job_id);
      opts.log("integrity_deferred", { evidence: job.evidence_id, ms: Date.now() - started });
      return null;
    }
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const outcome = await db.record(job.job_id, null, null, null, message.slice(0, 1500));
    opts.log("integrity_error", { evidence: job.evidence_id, attempt: job.attempts, outcome, error: message });
    return outcome;
  }
}

// Drains the queue, then waits for a notification or the poll interval. Stops cleanly when
// the signal aborts: the job in hand finishes first, so no claimed job is left half-done.
export async function run(db: Db, store: ObjectStore, opts: { bucket: string; log: Log; signal: AbortSignal; pollMs: number; wake: () => Promise<void> }) {
  while (!opts.signal.aborted) {
    let worked = false;
    try {
      worked = await processOne(db, store, opts);
    } catch (error) {
      opts.log("worker_error", { error: error instanceof Error ? error.message : String(error) });
      await sleep(Math.min(opts.pollMs, 5000), opts.signal);
    }
    if (!worked && !opts.signal.aborted) await Promise.race([opts.wake(), sleep(opts.pollMs, opts.signal)]);
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}
