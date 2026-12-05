// Shared setup for the end-to-end tests: the database pool, the S3-compatible store, and helpers
// that play a signed-in member (the way PostgREST runs calls), the integrity worker and the browser.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import pg from "pg";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Readable } from "node:stream";
import { completeUpload, signParts, startUpload, type Deps, type EvidenceEnv, ApiError } from "../../api/_lib/evidence.ts";
import type { Db, Job, ObjectStore, Outcome } from "../../shared/integrity-core.ts";

export const DB_URL = process.env.E2E_DATABASE_URL!;
export const S3_ENDPOINT = process.env.E2E_S3_ENDPOINT!;
export const BUCKET = "evidence";
export const ORG = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
export const INV = "11111111-1111-1111-1111-111111111111";
export const VIEWER = "22222222-2222-2222-2222-222222222222";
export const CASE = "c0000000-0000-0000-0000-0000000000e2";

export const pool = new pg.Pool({ connectionString: DB_URL, max: 4 });
export const s3 = new S3Client({ region: "ca-central-1", endpoint: S3_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
export const env: EvidenceEnv = { supabaseUrl: "http://unused", supabaseKey: "unused", bucket: BUCKET, maxBytes: 5 * 1024 ** 3, objectLockDays: 3650, kmsKeyId: null };

// Runs a database function the way PostgREST does for a signed-in member.
const retset = new Map<string, boolean>();
async function setReturning(fn: string) {
  if (!retset.has(fn)) retset.set(fn, (await pool.query("select bool_or(proretset) r from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace", [fn])).rows[0].r === true);
  return retset.get(fn)!;
}

export function memberRpc(userId: string, aal = "aal2") {
  return async (fn: string, args: Record<string, unknown>) => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, aal, role: "authenticated" })]);
      await c.query("set local role authenticated");
      const names = Object.keys(args);
      const sql = `select * from public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
      const { rows, fields } = await c.query(sql, names.map((n) => args[n]));
      await c.query("commit");
      // Like PostgREST: a set-returning function gives its rows, any other function its value.
      return (await setReturning(fn)) ? rows : fields.length === 1 && fields[0].name === fn ? rows[0]?.[fn] ?? null : rows[0] ?? null;
    } catch (e) {
      await c.query("rollback");
      const err = e as { code?: string; message: string };
      if (err.code === "42501") throw new ApiError(403, err.message);
      if (err.code === "23514") throw new ApiError(400, err.message);
      throw e;
    } finally {
      c.release();
    }
  };
}

export const workerDb: Db = {
  async claim() {
    const c = await pool.connect();
    try { await c.query("set role integrity_worker"); return (await c.query<Job>("select * from worker.claim_integrity_job()")).rows[0] ?? null; }
    finally { await c.query("reset role"); c.release(); }
  },
  async record(jobId, sha, size, version, error) {
    const c = await pool.connect();
    try {
      await c.query("set role integrity_worker");
      return (await c.query<{ o: Outcome }>("select worker.record_integrity_result($1,$2,$3,$4,$5) o", [jobId, sha, size, version, error])).rows[0].o;
    } finally { await c.query("reset role"); c.release(); }
  },
};
export const objectStore: ObjectStore = {
  async open(Bucket, Key) {
    const out = await s3.send(new GetObjectCommand({ Bucket, Key }));
    return { body: out.Body as Readable, versionId: out.VersionId ?? null, etag: out.ETag ?? null };
  },
};

// Plays the browser: hash the file, start, PUT every part to its signed URL, complete.
export async function browserUpload(deps: Deps, file: Buffer, name: string, mimeType: string, claimedSha?: string, caseId = CASE) {
  const sha256 = claimedSha ?? createHash("sha256").update(file).digest("hex");
  const start = await startUpload(deps, { caseId, title: name, filename: name, mimeType, size: file.length, sha256 });
  const numbers = Array.from({ length: start.partCount }, (_, i) => i + 1);
  const { parts } = await signParts(deps, { evidenceId: start.evidenceId, uploadId: start.uploadId, partNumbers: numbers });
  for (const p of parts) {
    const chunk = file.subarray((p.partNumber - 1) * start.partSize, p.partNumber * start.partSize);
    const res = await fetch(p.url, { method: "PUT", body: chunk });
    assert.equal(res.status, 200, `part ${p.partNumber} upload`);
  }
  await completeUpload(deps, { evidenceId: start.evidenceId, uploadId: start.uploadId });
  return start;
}

export const evidenceRow = async (id: string) => (await pool.query("select * from public.evidence_items where id = $1", [id])).rows[0];
export const custody = async (id: string) => (await pool.query("select * from public.custody_events where evidence_id = $1 order by chain_index", [id])).rows;
