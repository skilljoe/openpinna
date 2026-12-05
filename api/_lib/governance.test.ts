import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { canonicalJson, hashInput, sha256Hex, verifyManifest, type Manifest, type ManifestEvent } from "../../shared/custody.ts";
import { ApiError, readEvidenceEnv, type Storage } from "./evidence.ts";
import {
  carryOutDisposal, clientIp, disclosureFile, exportManifest, openDisclosure, placeHold, serviceFromQuery, signManifest, signerFromEnv,
  syncStorageHolds, type Service,
} from "./governance.ts";

const env = readEvidenceEnv({
  SUPABASE_URL: "https://ref.supabase.co", SUPABASE_PUBLISHABLE_KEY: "k", EVIDENCE_S3_BUCKET: "evidence",
  EVIDENCE_S3_REGION: "ca-central-1", EVIDENCE_S3_ACCESS_KEY_ID: "id", EVIDENCE_S3_SECRET_ACCESS_KEY: "secret",
});
const EV = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
const REQ = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const TOKEN = "A".repeat(43);

function storage(overrides: Partial<Storage> = {}) {
  const calls: unknown[][] = [];
  const s: Storage = {
    async createUpload() { return "u"; }, async signPart() { return ""; }, async listParts() { return []; }, async complete() {}, async abort() {}, async size() { return 0; },
    async signGet(b, k, v, d, ttl) { calls.push(["signGet", b, k, v, d, ttl]); return `https://s3/${k}`; },
    async setLegalHold(...a) { calls.push(["setLegalHold", ...a]); },
    async deleteAllVersions(...a) { calls.push(["deleteAllVersions", ...a]); return 2; },
    async exists(...a) { calls.push(["exists", ...a]); return false; },
    ...overrides,
  };
  return { s, calls };
}

function service(overrides: Partial<Service> = {}) {
  const calls: unknown[][] = [];
  const svc: Service = {
    async disclosureOpen(...a) { calls.push(["open", ...a]); return { id: "p", items: [] }; },
    async disclosureFile(...a) { calls.push(["file", ...a]); return { storage_bucket: "evidence", storage_key: "org/x/original", storage_version_id: "v1", sha256: "a".repeat(64), original_filename: "clip.mp4", mime_type: "video/mp4" }; },
    async disclosureManifest() { throw new Error("unused"); },
    async holdQueue() { return [{ evidence_id: EV, storage_bucket: "evidence", storage_key: "org/x/original", storage_version_id: "v1", want_hold: true }]; },
    async recordHold(...a) { calls.push(["recordHold", ...a]); },
    async disposalTarget() { return { evidence_id: EV, storage_bucket: "evidence", storage_key: "org/x/original", storage_version_id: "v1", blocker: null }; },
    async recordDisposal(...a) { calls.push(["recordDisposal", ...a]); return a[1] ? "approved" : "disposed"; },
    ...overrides,
  };
  return { svc, calls };
}

const rpcOf = (results: Record<string, unknown>) => {
  const calls: [string, Record<string, unknown>][] = [];
  return { calls, rpc: async (fn: string, args: Record<string, unknown>) => { calls.push([fn, args]); const r = results[fn]; if (r instanceof Error) throw r; return r; } };
};

async function chain(evidenceId: string, steps: { action: string; file_sha256?: string | null; note?: string | null }[]): Promise<ManifestEvent[]> {
  const out: ManifestEvent[] = [];
  for (const [i, s] of steps.entries()) {
    const e = { chain_index: i, hash_version: 2, action: s.action, actor_id: i === 1 ? null : "11111111-1111-1111-1111-111111111111", actor_label: i === 1 ? "system:integrity-worker" : null,
      note: s.note ?? null, file_sha256: s.file_sha256 ?? null, prev_hash: i ? out[i - 1].hash_signature : null, hash_signature: "", created_at: `2026-12-0${i + 1}T10:00:00.000000Z` };
    e.hash_signature = await sha256Hex(hashInput({ ...e, evidence_id: evidenceId }));
    out.push(e);
  }
  return out;
}

async function sampleManifest(): Promise<Manifest> {
  const sha = "a".repeat(64);
  return {
    format: "openpinna-manifest/1", generated_at: "2026-12-06T00:00:00.000000Z", organization: "Dept A",
    case: { id: "c", case_number: "24-001", title: "Collision" }, disclosure: null,
    items: [{ evidence_id: EV, title: "Bodycam", case_number: "24-001", original_filename: "clip.mp4", mime_type: "video/mp4", kind: "video", size_bytes: 10,
      captured_at: null, source_device: null, status: "verified", device_sha256: sha, verified_sha256: sha, verified_at: "2026-12-02T10:00:00.000000Z",
      custody: await chain(EV, [{ action: "INGEST_STARTED", file_sha256: sha }, { action: "HASH_VERIFIED", file_sha256: sha }, { action: "EXPORT", file_sha256: sha, note: "Verification manifest exported | with a pipe" }]) }],
  };
}

test("canonical JSON sorts keys at every level and refuses values two implementations could disagree on", () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, { d: "x", c: 2.5 }] }), '{"a":[true,null,{"c":2.5,"d":"x"}],"b":1}');
  assert.equal(canonicalJson({ é: "ü", a: undefined }), '{"é":"ü"}');
  assert.throws(() => canonicalJson({ n: Infinity }));
});

test("a signed manifest verifies offline, and any change to it is caught", async () => {
  const signer = signerFromEnv({ EVIDENCE_SIGNING_KEY: randomBytes(32).toString("base64") })!;
  const signed = signManifest(await sampleManifest(), signer);
  const report = await verifyManifest(signed, { [EV]: "a".repeat(64) });
  assert.equal(report.signature, "valid");
  assert.equal(report.key_id, signer.keyId);
  assert.ok(report.ok, JSON.stringify(report));
  assert.equal(report.items[0].file, "match");

  const edited = structuredClone(signed);
  edited.items[0].title = "Edited title";
  const r2 = await verifyManifest(edited);
  assert.equal(r2.signature, "invalid");
  assert.equal(r2.ok, false);

  // Re-signing a forged chain with another key keeps the signature valid but the key id changes,
  // and the forged event fails its own hash.
  const forged = structuredClone(signed);
  forged.items[0].custody[1].note = "inserted";
  const other = signerFromEnv({ EVIDENCE_SIGNING_KEY: randomBytes(32).toString("base64") })!;
  const r3 = await verifyManifest(signManifest(forged, other));
  assert.notEqual(r3.key_id, signer.keyId);
  assert.equal(r3.items[0].chain_intact, false);

  const r4 = await verifyManifest(signed, { [EV]: "b".repeat(64) });
  assert.equal(r4.items[0].file, "differs");
  assert.equal(r4.ok, false);
});

test("an unsigned manifest still checks its chains and says it is unsigned", async () => {
  const unsigned = signManifest(await sampleManifest(), null);
  assert.equal(unsigned.signature, null);
  const report = await verifyManifest(unsigned);
  assert.equal(report.signature, "unsigned");
  assert.ok(report.items[0].chain_intact);
});

test("a bad signing key is refused", () => {
  assert.throws(() => signerFromEnv({ EVIDENCE_SIGNING_KEY: "c2hvcnQ=" }), (e: ApiError) => e.status === 503);
  assert.equal(signerFromEnv({}), null);
});

test("storage holds are recorded only after storage confirms; refusals are recorded as errors", async () => {
  const ok = storage(), svc = service();
  assert.deepEqual(await syncStorageHolds(svc.svc, ok.s), { applied: 1, pending: 0, errors: [] });
  assert.deepEqual(ok.calls[0], ["setLegalHold", "evidence", "org/x/original", "v1", true]);
  assert.deepEqual(svc.calls[0], ["recordHold", EV, true, null]);

  const refusing = storage({ async setLegalHold() { const e = new Error("Bucket is missing Object Lock Configuration"); e.name = "InvalidRequest"; throw e; } });
  const svc2 = service();
  const out = await syncStorageHolds(svc2.svc, refusing.s);
  assert.equal(out.pending, 1);
  assert.deepEqual(svc2.calls[0], ["recordHold", EV, null, "InvalidRequest: Bucket is missing Object Lock Configuration"]);
});

test("placing a hold goes through the database, then syncs storage", async () => {
  const db = rpcOf({ place_legal_hold: "hhhhhhhh-hhhh-hhhh-hhhh-hhhhhhhhhhhh" });
  const svc = service(), st = storage();
  const out = await placeHold({ env, storage: st.s, rpc: db.rpc, service: svc.svc, signer: null }, { caseId: "cccccccc-cccc-cccc-cccc-cccccccccccc", reason: "Civil claim filed" });
  assert.equal(db.calls[0][0], "place_legal_hold");
  assert.equal(out.storage?.applied, 1);
  await assert.rejects(placeHold({ env, storage: st.s, rpc: db.rpc, service: null, signer: null }, { reason: "Civil claim filed" }), /either a whole case or one item/);
  await assert.rejects(placeHold({ env, storage: st.s, rpc: db.rpc, service: null, signer: null }, { evidenceId: EV, reason: "x" }), (e: ApiError) => e.status === 400);
});

test("disposal deletes every version, confirms the object is gone, then records it", async () => {
  const db = rpcOf({ authorize_disposal: null });
  const svc = service(), st = storage();
  const out = await carryOutDisposal({ env, storage: st.s, rpc: db.rpc, service: svc.svc, signer: null }, { requestId: REQ });
  assert.deepEqual(out, { requestId: REQ, status: "disposed", versionsDeleted: 2 });
  assert.deepEqual(svc.calls.at(-1), ["recordDisposal", REQ, null]);

  const stubborn = storage({ async exists() { return true; } });
  const svc2 = service();
  await assert.rejects(carryOutDisposal({ env, storage: stubborn.s, rpc: db.rpc, service: svc2.svc, signer: null }, { requestId: REQ }), (e: ApiError) => e.status === 409 && /nothing was disposed/.test(e.message));
  assert.match(String(svc2.calls.at(-1)?.[2]), /still present/);

  const blocked = service({ async disposalTarget() { return { evidence_id: EV, storage_bucket: null, storage_key: null, storage_version_id: null, blocker: "the item is under a legal hold" }; } });
  const st3 = storage();
  await assert.rejects(carryOutDisposal({ env, storage: st3.s, rpc: db.rpc, service: blocked.svc, signer: null }, { requestId: REQ }), /legal hold/);
  assert.equal(st3.calls.length, 0);

  await assert.rejects(carryOutDisposal({ env, storage: st.s, rpc: db.rpc, service: null, signer: null }, { requestId: REQ }), (e: ApiError) => e.status === 503);
  const refused = rpcOf({ authorize_disposal: new ApiError(403, "Only an admin can carry out a disposal.") });
  const st4 = storage();
  await assert.rejects(carryOutDisposal({ env, storage: st4.s, rpc: refused.rpc, service: svc.svc, signer: null }, { requestId: REQ }), (e: ApiError) => e.status === 403);
  assert.equal(st4.calls.length, 0);
});

test("manifests are exported through the database and signed", async () => {
  const signer = signerFromEnv({ EVIDENCE_SIGNING_KEY: randomBytes(32).toString("base64") })!;
  const db = rpcOf({ evidence_manifest: await sampleManifest() });
  const m = await exportManifest({ env, storage: storage().s, rpc: db.rpc, service: null, signer }, { caseId: "cccccccc-cccc-cccc-cccc-cccccccccccc" });
  assert.equal(m.signature?.key_id, signer.keyId);
  assert.deepEqual(db.calls[0], ["evidence_manifest", { p_case: "cccccccc-cccc-cccc-cccc-cccccccccccc", p_evidence: null }]);
});

test("recipients: malformed links are refused before the database; files get 5-minute links to the exact version", async () => {
  const svc = service(), st = storage();
  const deps = { service: svc.svc, storage: st.s, signer: null, ip: "203.0.113.7", userAgent: "Test" };
  await assert.rejects(openDisclosure(deps, { token: "short" }), (e: ApiError) => e.status === 403);
  assert.equal(svc.calls.length, 0);
  await openDisclosure(deps, { token: TOKEN });
  assert.deepEqual(svc.calls[0], ["open", TOKEN, "203.0.113.7", "Test"]);
  const out = await disclosureFile(deps, { token: TOKEN, evidenceId: EV, action: "DOWNLOAD" });
  assert.equal(out.expiresInSeconds, 300);
  assert.deepEqual(st.calls[0].slice(0, 4), ["signGet", "evidence", "org/x/original", "v1"]);
  assert.match(String(st.calls[0][4]), /^attachment; filename="clip.mp4"/);
  await assert.rejects(disclosureFile(deps, { token: TOKEN, evidenceId: EV, action: "SEAL" }), /VIEW or DOWNLOAD/);
});

test("service errors keep the database's message and status", async () => {
  const svc = serviceFromQuery(async () => { throw Object.assign(new Error("this disclosure link is invalid, expired or revoked"), { code: "42501" }); });
  await assert.rejects(svc.disclosureOpen(TOKEN, null, null), (e: ApiError) => e.status === 403 && e.message === "This disclosure link is invalid, expired or revoked.");
  const down = serviceFromQuery(async () => { throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }); });
  await assert.rejects(down.holdQueue(1), (e: ApiError) => e.status === 502);
});

test("client IP comes from the platform headers and must look like an address", () => {
  assert.equal(clientIp(new Request("https://x", { headers: { "x-forwarded-for": "198.51.100.4, 10.0.0.1" } })), "198.51.100.4");
  assert.equal(clientIp(new Request("https://x", { headers: { "x-real-ip": "2001:db8::1" } })), "2001:db8::1");
  assert.equal(clientIp(new Request("https://x", { headers: { "x-forwarded-for": "<script>" } })), null);
});
