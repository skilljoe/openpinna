// Integrity worker entry point. Configuration comes only from the environment:
//   DATABASE_URL       Postgres connection for a login role granted integrity_worker
//                      (it can claim jobs and record results, nothing else)
//   EVIDENCE_S3_BUCKET, EVIDENCE_S3_REGION, EVIDENCE_S3_ACCESS_KEY_ID, EVIDENCE_S3_SECRET_ACCESS_KEY
//   EVIDENCE_S3_ENDPOINT, EVIDENCE_S3_FORCE_PATH_STYLE   (Supabase Storage or MinIO; unset for AWS)
//   WORKER_CONCURRENCY (default 2), WORKER_POLL_MS (default 30000)
// Grant read-only storage access (s3:GetObject, s3:GetObjectVersion) to these credentials.

import pg from "pg";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Readable } from "node:stream";
import { run, type Db, type Job, type ObjectStore, type Outcome } from "../../../shared/integrity-core.ts";

const env = process.env;
const required = ["DATABASE_URL", "EVIDENCE_S3_BUCKET", "EVIDENCE_S3_REGION", "EVIDENCE_S3_ACCESS_KEY_ID", "EVIDENCE_S3_SECRET_ACCESS_KEY"];
const missing = required.filter((k) => !env[k]);
if (missing.length) {
  console.error(JSON.stringify({ event: "config_error", missing }));
  process.exit(2);
}

const log = (event: string, fields: Record<string, unknown>) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: Number(env.WORKER_CONCURRENCY || 2) + 1, application_name: "openpinna-integrity-worker" });

const db: Db = {
  async claim() {
    const { rows } = await pool.query<Job>("select * from worker.claim_integrity_job()");
    return rows[0] ?? null;
  },
  async record(jobId, sha256, size, versionId, error) {
    const { rows } = await pool.query<{ outcome: Outcome }>(
      "select worker.record_integrity_result($1, $2, $3, $4, $5) as outcome", [jobId, sha256, size, versionId, error]);
    return rows[0].outcome;
  },
};

const s3 = new S3Client({
  region: env.EVIDENCE_S3_REGION,
  endpoint: env.EVIDENCE_S3_ENDPOINT || undefined,
  forcePathStyle: env.EVIDENCE_S3_FORCE_PATH_STYLE === "true",
  credentials: { accessKeyId: env.EVIDENCE_S3_ACCESS_KEY_ID!, secretAccessKey: env.EVIDENCE_S3_SECRET_ACCESS_KEY! },
});
const store: ObjectStore = {
  async open(Bucket, Key) {
    const out = await s3.send(new GetObjectCommand({ Bucket, Key }));
    if (!out.Body) throw new Error("Storage returned no body");
    return { body: out.Body as Readable, versionId: out.VersionId ?? null, etag: out.ETag ?? null };
  },
};

// One listening connection wakes idle loops as soon as an upload completes.
const waiters = new Set<() => void>();
const listener = new pg.Client({ connectionString: env.DATABASE_URL });
await listener.connect();
listener.on("notification", () => { for (const w of waiters) w(); waiters.clear(); });
await listener.query("listen integrity_jobs");
const wake = () => new Promise<void>((resolve) => waiters.add(resolve));

const controller = new AbortController();
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { log("shutdown", { signal: sig }); controller.abort(); for (const w of waiters) w(); });

const concurrency = Number(env.WORKER_CONCURRENCY || 2);
const pollMs = Number(env.WORKER_POLL_MS || 30_000);
log("started", { concurrency, pollMs, bucket: env.EVIDENCE_S3_BUCKET });
await Promise.all(Array.from({ length: concurrency }, () => run(db, store, { bucket: env.EVIDENCE_S3_BUCKET!, log, signal: controller.signal, pollMs, wake })));
await listener.end();
await pool.end();
log("stopped", {});
