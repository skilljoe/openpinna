// End-to-end: the real database schema, the real API handlers and the real integrity worker,
// against an S3-compatible server with Object Lock. Started by tests/e2e/run.sh, which provides
// E2E_DATABASE_URL (a fresh database with every migration applied) and E2E_S3_ENDPOINT.
//
// The browser is played by plain fetch() calls to the signed part URLs, exactly as the
// workspace does. Database calls are made as the signed-in member (role authenticated with
// their JWT claims), the same way PostgREST runs them in production.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { CreateBucketCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { accessFile, awsStorage, completeUpload, objectStoreFromS3, signParts, startUpload, verifyNow, workerFromEnv, type Deps, type EvidenceEnv, ApiError, MiB } from "../../api/_lib/evidence.ts";
import { processJob, processOne, type Db, type Job, type ObjectStore, type Outcome } from "../../shared/integrity-core.ts";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import type { Readable } from "node:stream";

const DB_URL = process.env.E2E_DATABASE_URL!;
const S3_ENDPOINT = process.env.E2E_S3_ENDPOINT!;
const BUCKET = "evidence";
const ORG = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const INV = "11111111-1111-1111-1111-111111111111";
const VIEWER = "22222222-2222-2222-2222-222222222222";
const CASE = "c0000000-0000-0000-0000-0000000000e2";

const pool = new pg.Pool({ connectionString: DB_URL, max: 4 });
const s3 = new S3Client({ region: "ca-central-1", endpoint: S3_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
const env: EvidenceEnv = { supabaseUrl: "http://unused", supabaseKey: "unused", bucket: BUCKET, maxBytes: 5 * 1024 ** 3, objectLockDays: 3650, kmsKeyId: null };

// Runs a database function the way PostgREST does for a signed-in member.
function memberRpc(userId: string, aal = "aal2") {
  return async (fn: string, args: Record<string, unknown>) => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, aal, role: "authenticated" })]);
      await c.query("set local role authenticated");
      const names = Object.keys(args);
      const sql = `select * from public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
      const { rows } = await c.query(sql, names.map((n) => args[n]));
      await c.query("commit");
      return rows;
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

const workerDb: Db = {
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
const objectStore: ObjectStore = {
  async open(Bucket, Key) {
    const out = await s3.send(new GetObjectCommand({ Bucket, Key }));
    return { body: out.Body as Readable, versionId: out.VersionId ?? null, etag: out.ETag ?? null };
  },
};

// Plays the browser: hash the file, start, PUT every part to its signed URL, complete.
async function browserUpload(deps: Deps, file: Buffer, name: string, mimeType: string, claimedSha?: string) {
  const sha256 = claimedSha ?? createHash("sha256").update(file).digest("hex");
  const start = await startUpload(deps, { caseId: CASE, title: name, filename: name, mimeType, size: file.length, sha256 });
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

const evidenceRow = async (id: string) => (await pool.query("select * from public.evidence_items where id = $1", [id])).rows[0];
const custody = async (id: string) => (await pool.query("select * from public.custody_events where evidence_id = $1 order by chain_index", [id])).rows;

before(async () => {
  await s3.send(new CreateBucketCommand({ Bucket: BUCKET, ObjectLockEnabledForBucket: true }));
  await pool.query(`insert into auth.users (id) values ($1), ($2)`, [INV, VIEWER]);
  await pool.query(`insert into public.organizations (id, name) values ($1, 'E2E Police Service')`, [ORG]);
  await pool.query(`insert into public.memberships values ($1, $2, 'investigator'), ($1, $3, 'viewer')`, [ORG, INV, VIEWER]);
  await pool.query(`insert into public.cases (id, org_id, case_number, title, created_by) values ($1, $2, 'E2E-1', 'End-to-end case', $3)`, [CASE, ORG, INV]);
});
after(async () => { await pool.end(); });

test("a 20 MiB video goes browser → storage → worker → verified, with every step in custody", async () => {
  const real = awsStorage(s3);
  const locks: (Date | null)[] = [];
  const deps: Deps = { env, storage: { ...real, createUpload: (b, k, t, until, kms) => { locks.push(until); return real.createUpload(b, k, t, until, kms); } }, rpc: memberRpc(INV) };
  const file = randomBytes(20 * MiB + 12345);
  const { evidenceId, partCount } = await browserUpload(deps, file, "AXON_Body_4_0412.mp4", "video/mp4");
  assert.equal(partCount, 3);
  assert.equal((await evidenceRow(evidenceId)).status, "verifying");

  assert.equal(await processOne(workerDb, objectStore, { bucket: BUCKET, log: () => {} }), true);
  const row = await evidenceRow(evidenceId);
  assert.equal(row.status, "verified");
  assert.equal(row.verified_sha256, createHash("sha256").update(file).digest("hex"));
  assert.ok(row.storage_version_id && !row.storage_version_id.startsWith("etag:"), "versioned store gives a version id");

  // Write-once: the upload asks storage to retain the original for the configured 3,650 days.
  // (moto, the local S3 stand-in, ignores lock settings on multipart uploads; AWS applies them,
  // and the deployment guide also sets a default retention rule on the bucket.)
  assert.ok(locks[0]! > new Date(Date.now() + 3649 * 86_400_000), "retention requested");
  const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: row.storage_path }));
  assert.equal(head.VersionId, row.storage_version_id, "custody points at the exact stored version");

  const events = await custody(evidenceId);
  assert.deepEqual(events.map((e) => e.action), ["INGEST_STARTED", "UPLOAD_RECEIVED", "HASH_VERIFIED"]);
  assert.equal(events[2].actor_label, "system:integrity-worker");

  // A viewer opens it: the view is recorded first, and the link returns the exact bytes.
  const viewer: Deps = { env, storage: awsStorage(s3), rpc: memberRpc(VIEWER) };
  const access = await accessFile(viewer, { evidenceId, action: "VIEW" });
  const got = Buffer.from(await (await fetch(access.url)).arrayBuffer());
  assert.equal(createHash("sha256").update(got).digest("hex"), row.verified_sha256);
  const last = (await custody(evidenceId)).at(-1);
  assert.equal(last.action, "VIEW");
  assert.equal(last.actor_id, VIEWER);
  await assert.rejects(accessFile(viewer, { evidenceId, action: "DOWNLOAD" }), /reason/);
});

test("a file altered in storage after upload is caught as a mismatch", async () => {
  const deps: Deps = { env, storage: awsStorage(s3), rpc: memberRpc(INV) };
  const file = randomBytes(1024);
  const { evidenceId } = await browserUpload(deps, file, "scene.jpg", "image/jpeg");
  const row = await evidenceRow(evidenceId);
  // Someone with storage credentials overwrites the object before the worker runs.
  const tampered = Buffer.from(file); tampered[0] ^= 0xff;
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: row.storage_path, Body: tampered }));
  await processOne(workerDb, objectStore, { bucket: BUCKET, log: () => {} });
  assert.equal((await evidenceRow(evidenceId)).status, "mismatch");
  assert.equal((await custody(evidenceId)).at(-1).action, "HASH_MISMATCH");
  await assert.rejects(accessFile(deps, { evidenceId, action: "VIEW" }), /integrity check/);
});

test("a device that lies about the hash cannot get a file verified", async () => {
  const deps: Deps = { env, storage: awsStorage(s3), rpc: memberRpc(INV) };
  const { evidenceId } = await browserUpload(deps, randomBytes(2048), "notes.pdf", "application/pdf", "0".repeat(64));
  await processOne(workerDb, objectStore, { bucket: BUCKET, log: () => {} });
  assert.equal((await evidenceRow(evidenceId)).status, "mismatch");
});

test("an upload missing a part cannot be completed", async () => {
  const deps: Deps = { env, storage: awsStorage(s3), rpc: memberRpc(INV) };
  const file = randomBytes(17 * MiB);
  const start = await startUpload(deps, { caseId: CASE, filename: "partial.mp4", mimeType: "video/mp4", size: file.length, sha256: createHash("sha256").update(file).digest("hex") });
  const { parts } = await signParts(deps, { evidenceId: start.evidenceId, uploadId: start.uploadId, partNumbers: [1, 2] });
  for (const p of parts) await fetch(p.url, { method: "PUT", body: file.subarray((p.partNumber - 1) * start.partSize, p.partNumber * start.partSize) });
  await assert.rejects(completeUpload(deps, { evidenceId: start.evidenceId, uploadId: start.uploadId }), /2 of 3 parts/);
  assert.equal((await evidenceRow(start.evidenceId)).status, "uploading");
});

test("a member without two-step sign-in cannot start an upload, and nothing reaches storage", async () => {
  const deps: Deps = { env, storage: awsStorage(s3), rpc: memberRpc(INV, "aal1") };
  await assert.rejects(startUpload(deps, { caseId: CASE, filename: "x.bin", size: 10, sha256: "a".repeat(64) }), (e: ApiError) => e.status === 403);
});

test("the API's immediate check verifies a small file at once, through a login role that can only check files", async () => {
  await pool.query("do $$ begin if not exists (select 1 from pg_roles where rolname = 'e2e_verifier') then create role e2e_verifier login; end if; end $$");
  await pool.query("grant integrity_worker to e2e_verifier");
  const url = DB_URL.replace("postgresql://postgres@", "postgresql://e2e_verifier@");
  const worker = workerFromEnv({ INTEGRITY_DATABASE_URL: url })!;
  const deps: Deps = { env, storage: awsStorage(s3), rpc: memberRpc(INV) };
  const file = randomBytes(300 * 1024);
  const { evidenceId } = await browserUpload(deps, file, "statement.pdf", "application/pdf");
  const out = await verifyNow({ ...deps, worker, objects: objectStoreFromS3(s3), check: processJob, inlineMaxBytes: 1024 ** 3, budgetMs: 30_000 }, { evidenceId });
  assert.deepEqual(out, { evidenceId, status: "verified" });
  assert.equal((await custody(evidenceId)).at(-1).actor_label, "system:integrity-worker");
  // That role can do nothing else.
  const direct = new pg.Client({ connectionString: url });
  await direct.connect();
  await assert.rejects(direct.query("select * from public.evidence_items"), /permission denied/);
  await assert.rejects(direct.query("select * from private.integrity_jobs"), /permission denied/);
  await direct.end();
});
