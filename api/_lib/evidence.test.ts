import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, MiB, accessFile, cancelUpload, verifyNow, completeUpload, contentDisposition, kindFor, memberRpc, partSizeFor,
  readEvidenceEnv, serveEvidence, signParts, startUpload, type Deps, type EvidenceEnv, type Storage,
} from "./evidence.ts";

const EVIDENCE = "e1e1e1e1-0000-4000-8000-000000000001";
const CASE = "c1c1c1c1-0000-4000-8000-000000000001";
const KEY = `org/o/case/${CASE}/evidence/${EVIDENCE}/original`;
const SHA = "a".repeat(64);

const ENV_SOURCE = {
  SUPABASE_URL: "https://ref.supabase.co/",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  EVIDENCE_S3_BUCKET: "evidence",
  EVIDENCE_S3_REGION: "ca-central-1",
  EVIDENCE_S3_ACCESS_KEY_ID: "id",
  EVIDENCE_S3_SECRET_ACCESS_KEY: "secret",
};
const env: EvidenceEnv = readEvidenceEnv(ENV_SOURCE);

type Call = [string, ...unknown[]];
function fakeStorage(parts: { PartNumber: number; ETag: string; Size: number }[] = [], storedSize = 0) {
  const calls: Call[] = [];
  const storage: Storage = {
    async createUpload(...a) { calls.push(["createUpload", ...a]); return "upload-1"; },
    async signPart(b, k, u, n, ttl) { calls.push(["signPart", b, k, u, n, ttl]); return `https://s3/${k}?part=${n}`; },
    async listParts(...a) { calls.push(["listParts", ...a]); return parts; },
    async complete(...a) { calls.push(["complete", ...a]); },
    async abort(...a) { calls.push(["abort", ...a]); },
    async size(...a) { calls.push(["size", ...a]); return storedSize; },
    async signGet(b, k, v, d, ttl) { calls.push(["signGet", b, k, v, d, ttl]); return `https://s3/${k}?get`; },
    async setLegalHold(...a) { calls.push(["setLegalHold", ...a]); },
    async deleteAllVersions(...a) { calls.push(["deleteAllVersions", ...a]); return 1; },
    async exists(...a) { calls.push(["exists", ...a]); return false; },
  };
  return { storage, calls };
}
function fakeRpc(results: Record<string, unknown>) {
  const calls: [string, Record<string, unknown>][] = [];
  return {
    calls,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push([fn, args]);
      const r = results[fn];
      if (r instanceof Error) throw r;
      return r;
    },
  };
}
const target = (size: number) => [{ storage_bucket: "evidence", storage_key: KEY, size_bytes: size, mime_type: "video/mp4" }];

test("environment: missing values fail loudly, URL is normalized, object lock is validated", () => {
  assert.equal(env.supabaseUrl, "https://ref.supabase.co");
  assert.equal(env.objectLockDays, null);
  assert.throws(() => readEvidenceEnv({ ...ENV_SOURCE, EVIDENCE_S3_BUCKET: "" }), (e: ApiError) => e.status === 503 && /EVIDENCE_S3_BUCKET/.test(e.detail!));
  assert.throws(() => readEvidenceEnv({ ...ENV_SOURCE, EVIDENCE_OBJECT_LOCK_DAYS: "-1" }), ApiError);
  assert.equal(readEvidenceEnv({ ...ENV_SOURCE, EVIDENCE_OBJECT_LOCK_DAYS: "3650" }).objectLockDays, 3650);
});

test("part size keeps every file within 10,000 parts and at least 8 MiB per part", () => {
  assert.equal(partSizeFor(1), 8 * MiB);
  assert.equal(partSizeFor(80 * 1024 * MiB), 9 * MiB); // 80 GiB
  const fiveTiB = 5 * 1024 ** 4;
  assert.ok(Math.ceil(fiveTiB / partSizeFor(fiveTiB)) <= 10_000);
});

test("file kinds and download names", () => {
  assert.equal(kindFor("video/mp4"), "video");
  assert.equal(kindFor("audio/wav"), "audio");
  assert.equal(kindFor("image/jpeg"), "image");
  assert.equal(kindFor("application/pdf"), "document");
  assert.equal(kindFor("application/zip"), "other");
  assert.equal(contentDisposition("attachment", 'Café "cam".mp4'), `attachment; filename="Caf_ _cam_.mp4"; filename*=UTF-8''Caf%C3%A9%20%22cam%22.mp4`);
});

test("startUpload records the evidence through the database and opens a multipart upload at the database's key", async () => {
  const { storage, calls } = fakeStorage();
  const db = fakeRpc({ begin_evidence_upload: [{ evidence_id: EVIDENCE, org_id: "o", storage_key: KEY }], upload_target: target(20 * MiB) });
  const out = await startUpload({ env, storage, rpc: db.rpc }, {
    caseId: CASE, title: "Bodycam", filename: "cam.mp4", mimeType: "video/mp4", size: 20 * MiB, sha256: SHA.toUpperCase(), capturedAt: "2026-12-01T13:42:00Z",
  });
  assert.deepEqual(out, { evidenceId: EVIDENCE, uploadId: "upload-1", partSize: 8 * MiB, partCount: 3 });
  assert.equal(db.calls[0][0], "begin_evidence_upload");
  assert.equal(db.calls[0][1].p_sha256, SHA, "hash is normalized to lowercase");
  assert.equal(db.calls[0][1].p_kind, "video");
  assert.deepEqual(calls[0], ["createUpload", "evidence", KEY, "video/mp4", null, null]);
});

test("startUpload applies object lock retention and KMS when configured", async () => {
  const { storage, calls } = fakeStorage();
  const db = fakeRpc({ begin_evidence_upload: [{ evidence_id: EVIDENCE }], upload_target: target(1) });
  const locked = { ...env, objectLockDays: 10, kmsKeyId: "arn:aws:kms:key" };
  await startUpload({ env: locked, storage, rpc: db.rpc, now: () => new Date("2026-12-05T00:00:00Z") },
    { caseId: CASE, filename: "a.jpg", mimeType: "image/jpeg", size: 1, sha256: SHA });
  assert.equal((calls[0][4] as Date).toISOString(), "2026-12-15T00:00:00.000Z");
  assert.equal(calls[0][5], "arn:aws:kms:key");
});

test("startUpload rejects bad input before touching the database", async () => {
  const { storage } = fakeStorage();
  const db = fakeRpc({});
  const deps: Deps = { env, storage, rpc: db.rpc };
  const base = { caseId: CASE, filename: "a.bin", size: 10, sha256: SHA };
  await assert.rejects(startUpload(deps, { ...base, caseId: "nope" }), /Invalid case/);
  await assert.rejects(startUpload(deps, { ...base, sha256: "abc" }), /SHA-256/);
  await assert.rejects(startUpload(deps, { ...base, size: -1 }), /size/);
  await assert.rejects(startUpload(deps, { ...base, size: 1.5 }), /size/);
  await assert.rejects(startUpload({ ...deps, env: { ...env, maxBytes: 5 } }, base), (e: ApiError) => e.status === 413);
  await assert.rejects(startUpload(deps, { ...base, capturedAt: "yesterday" }), /capture time/);
  assert.equal(db.calls.length, 0);
});

test("startUpload refuses when the database and the API disagree about the bucket", async () => {
  const { storage, calls } = fakeStorage();
  const db = fakeRpc({ begin_evidence_upload: [{ evidence_id: EVIDENCE }], upload_target: [{ ...target(1)[0], storage_bucket: "other" }] });
  await assert.rejects(startUpload({ env, storage, rpc: db.rpc }, { caseId: CASE, filename: "a", size: 1, sha256: SHA }), (e: ApiError) => e.status === 503);
  assert.equal(calls.length, 0);
});

test("signParts signs only part numbers inside the file", async () => {
  const { storage } = fakeStorage();
  const db = fakeRpc({ upload_target: target(20 * MiB) });
  const out = await signParts({ env, storage, rpc: db.rpc }, { evidenceId: EVIDENCE, uploadId: "upload-1", partNumbers: [1, 3] });
  assert.deepEqual(out.parts.map((p) => p.partNumber), [1, 3]);
  assert.match(out.parts[0].url, /part=1/);
  await assert.rejects(signParts({ env, storage, rpc: db.rpc }, { evidenceId: EVIDENCE, uploadId: "upload-1", partNumbers: [4] }), /part number/);
  await assert.rejects(signParts({ env, storage, rpc: db.rpc }, { evidenceId: EVIDENCE, uploadId: "upload-1", partNumbers: Array.from({ length: 101 }, (_, i) => i + 1) }), /1 to 100/);
});

test("completeUpload uses storage's own part list and refuses an incomplete file", async () => {
  const size = 20 * MiB;
  const partial = fakeStorage([{ PartNumber: 1, ETag: '"a"', Size: 8 * MiB }, { PartNumber: 2, ETag: '"b"', Size: 8 * MiB }]);
  const db = fakeRpc({ upload_target: target(size), complete_evidence_upload: null });
  await assert.rejects(completeUpload({ env, storage: partial.storage, rpc: db.rpc }, { evidenceId: EVIDENCE, uploadId: "upload-1" }), (e: ApiError) => e.status === 409 && /2 of 3 parts/.test(e.message));
  assert.ok(!db.calls.some(([fn]) => fn === "complete_evidence_upload"));

  const full = fakeStorage([{ PartNumber: 3, ETag: '"c"', Size: 4 * MiB }, { PartNumber: 1, ETag: '"a"', Size: 8 * MiB }, { PartNumber: 2, ETag: '"b"', Size: 8 * MiB }], size);
  const out = await completeUpload({ env, storage: full.storage, rpc: db.rpc }, { evidenceId: EVIDENCE, uploadId: "upload-1" });
  assert.deepEqual(out, { evidenceId: EVIDENCE, status: "verifying" });
  const complete = full.calls.find(([n]) => n === "complete")!;
  assert.deepEqual(complete[4], [{ PartNumber: 1, ETag: '"a"' }, { PartNumber: 2, ETag: '"b"' }, { PartNumber: 3, ETag: '"c"' }]);
  assert.equal(db.calls.at(-1)![0], "complete_evidence_upload");
});

test("completeUpload stops if storage reports a different size after assembly", async () => {
  const s = fakeStorage([{ PartNumber: 1, ETag: '"a"', Size: 10 }], 9);
  const db = fakeRpc({ upload_target: target(10) });
  await assert.rejects(completeUpload({ env, storage: s.storage, rpc: db.rpc }, { evidenceId: EVIDENCE, uploadId: "u" }), (e: ApiError) => e.status === 502);
  assert.ok(!db.calls.some(([fn]) => fn === "complete_evidence_upload"));
});

test("cancelUpload aborts the storage upload and records the cancellation", async () => {
  const s = fakeStorage();
  const db = fakeRpc({ upload_target: target(10), cancel_evidence_upload: null });
  await cancelUpload({ env, storage: s.storage, rpc: db.rpc }, { evidenceId: EVIDENCE, uploadId: "u", reason: "Wrong file" });
  assert.equal(s.calls[0][0], "abort");
  assert.deepEqual(db.calls.at(-1), ["cancel_evidence_upload", { p_evidence: EVIDENCE, p_reason: "Wrong file" }]);
});

test("accessFile records the access before signing a short link for the exact stored version", async () => {
  const s = fakeStorage();
  const db = fakeRpc({ record_evidence_access: [{ storage_bucket: "evidence", storage_key: KEY, storage_version_id: "v-9", sha256: SHA, original_filename: "cam.mp4", mime_type: "video/mp4" }] });
  const out = await accessFile({ env, storage: s.storage, rpc: db.rpc }, { evidenceId: EVIDENCE, action: "DOWNLOAD", reason: "Crown disclosure" });
  assert.deepEqual(db.calls[0], ["record_evidence_access", { p_evidence: EVIDENCE, p_action: "DOWNLOAD", p_reason: "Crown disclosure" }]);
  assert.deepEqual(s.calls[0], ["signGet", "evidence", KEY, "v-9", `attachment; filename="cam.mp4"; filename*=UTF-8''cam.mp4`, 300]);
  assert.equal(out.sha256, SHA);

  const etagOnly = fakeRpc({ record_evidence_access: [{ storage_bucket: "evidence", storage_key: KEY, storage_version_id: "etag:abc", original_filename: "x" }] });
  const s2 = fakeStorage();
  await accessFile({ env, storage: s2.storage, rpc: etagOnly.rpc }, { evidenceId: EVIDENCE, action: "VIEW" });
  assert.equal(s2.calls[0][3], null, "an ETag is not a version id");
  assert.match(String(s2.calls[0][4]), /^inline;/);
  await assert.rejects(accessFile({ env, storage: s2.storage, rpc: etagOnly.rpc }, { evidenceId: EVIDENCE, action: "SEAL" }), /VIEW or DOWNLOAD/);
});

test("accessFile issues no link when the database refuses", async () => {
  const s = fakeStorage();
  const db = fakeRpc({ record_evidence_access: new ApiError(403, "You cannot open this evidence.") });
  await assert.rejects(accessFile({ env, storage: s.storage, rpc: db.rpc }, { evidenceId: EVIDENCE, action: "VIEW" }), (e: ApiError) => e.status === 403);
  assert.equal(s.calls.length, 0);
});

test("memberRpc sends the member's token and maps database refusals", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const reply = (status: number, body: unknown) => async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: init! });
    return new Response(JSON.stringify(body), { status });
  };
  const ok = memberRpc(env, "tok", reply(200, [{ a: 1 }]) as typeof fetch);
  assert.deepEqual(await ok("upload_target", { p_evidence: EVIDENCE }), [{ a: 1 }]);
  assert.equal(seen[0].url, "https://ref.supabase.co/rest/v1/rpc/upload_target");
  const h = seen[0].init.headers as Record<string, string>;
  assert.equal(h.Authorization, "Bearer tok");
  assert.equal(h.apikey, "sb_publishable_x");

  await assert.rejects(memberRpc(env, "t", reply(403, { code: "42501", message: "you cannot open this evidence" }) as typeof fetch)("x", {}), (e: ApiError) => e.status === 403 && e.message === "You cannot open this evidence.");
  await assert.rejects(memberRpc(env, "t", reply(400, { code: "23514", message: "a download needs a reason" }) as typeof fetch)("x", {}), (e: ApiError) => e.status === 400);
  await assert.rejects(memberRpc(env, "t", reply(401, { code: "PGRST301", message: "JWT expired" }) as typeof fetch)("x", {}), (e: ApiError) => e.status === 401);
  await assert.rejects(memberRpc(env, "t", reply(500, { message: "boom" }) as typeof fetch)("x", {}), (e: ApiError) => e.status === 502);
});

test("serveEvidence requires POST, JSON and a bearer token, and never leaks internals", async () => {
  const handler = async () => ({ ok: true });
  const req = (init: RequestInit) => new Request("https://openpinna.ca/api/evidence/access", init);
  const json = { "content-type": "application/json" };
  assert.equal((await serveEvidence(req({ method: "GET" }), ENV_SOURCE, handler)).status, 405);
  assert.equal((await serveEvidence(req({ method: "POST", headers: json, body: "{}" }), ENV_SOURCE, handler)).status, 401);
  assert.equal((await serveEvidence(req({ method: "POST", headers: { ...json, authorization: "Bearer t" }, body: "{}" }), {}, handler)).status, 503);
  assert.equal((await serveEvidence(req({ method: "POST", headers: { ...json, authorization: "Bearer t" }, body: "nope" }), ENV_SOURCE, handler)).status, 400);
  const { storage } = fakeStorage();
  const good = await serveEvidence(req({ method: "POST", headers: { ...json, authorization: "Bearer t" }, body: "{}" }), ENV_SOURCE, handler, { storage });
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("cache-control"), "no-store");
  const boom = await serveEvidence(req({ method: "POST", headers: { ...json, authorization: "Bearer t" }, body: "{}" }), ENV_SOURCE, async () => { throw new Error("secret detail"); }, { storage });
  assert.equal(boom.status, 500);
  assert.doesNotMatch(await boom.text(), /secret detail/);
});

test("verifyNow checks a just-completed file at once, and leaves large files for the worker", async () => {
  const { processJob } = await import("../../shared/integrity-core.ts");
  const recorded: unknown[][] = [];
  const job = { job_id: "j", evidence_id: EVIDENCE, storage_bucket: "evidence", storage_key: KEY, expected_sha256: SHA, expected_size: 3, attempts: 1 };
  const worker = {
    claimed: [] as string[],
    async claim() { return null; },
    async claimFor(id: string) { this.claimed.push(id); return job; },
    async record(...a: unknown[]) { recorded.push(a); return "verified" as const; },
    async release() {},
  };
  async function* bytes() { yield new TextEncoder().encode("abc"); }
  const objects = { async open() { return { body: bytes(), versionId: "v1", etag: null }; } };
  const base = { env, storage: fakeStorage().storage, objects, check: processJob, inlineMaxBytes: 100, budgetMs: 5000 };

  const db = fakeRpc({ integrity_status: [{ status: "verifying", size_bytes: 3 }] });
  assert.deepEqual(await verifyNow({ ...base, rpc: db.rpc, worker }, { evidenceId: EVIDENCE }), { evidenceId: EVIDENCE, status: "verified" });
  assert.deepEqual(worker.claimed, [EVIDENCE]);
  assert.equal(recorded[0][1], "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); // SHA-256 of "abc"

  const big = fakeRpc({ integrity_status: [{ status: "verifying", size_bytes: 101 }] });
  assert.deepEqual(await verifyNow({ ...base, rpc: big.rpc, worker }, { evidenceId: EVIDENCE }), { evidenceId: EVIDENCE, status: "verifying", queued: true });
  assert.deepEqual(await verifyNow({ ...base, rpc: db.rpc, worker: null }, { evidenceId: EVIDENCE }), { evidenceId: EVIDENCE, status: "verifying", queued: true });
  const done = fakeRpc({ integrity_status: [{ status: "verified", size_bytes: 3 }] });
  assert.deepEqual(await verifyNow({ ...base, rpc: done.rpc, worker }, { evidenceId: EVIDENCE }), { evidenceId: EVIDENCE, status: "verified" });
  assert.equal(worker.claimed.length, 1, "nothing is claimed for an item that is not waiting");
});
