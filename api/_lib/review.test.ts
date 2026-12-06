import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, readEvidenceEnv, type Storage } from "./evidence.ts";
import { derivativeLink, viewerLinks, VIEWER_TTL_SECONDS } from "./review.ts";

const env = readEvidenceEnv({
  SUPABASE_URL: "https://ref.supabase.co", SUPABASE_PUBLISHABLE_KEY: "k", EVIDENCE_S3_BUCKET: "evidence",
  EVIDENCE_S3_REGION: "ca-central-1", EVIDENCE_S3_ACCESS_KEY_ID: "id", EVIDENCE_S3_SECRET_ACCESS_KEY: "secret",
});
const EV = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
const D = "d1111111-1111-1111-1111-111111111111";

function storage() {
  const calls: unknown[][] = [];
  const s = { async signGet(b: string, k: string, v: string | null, d: string, ttl: number) { calls.push([b, k, v, d, ttl]); return `https://s3/${k}`; } } as unknown as Storage;
  return { s, calls };
}

test("viewer links come only after the database records the view, and point at the exact original version", async () => {
  const st = storage();
  const calls: unknown[] = [];
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push([fn, args]);
    return [
      { role: "original", derivative_id: null, storage_bucket: "evidence", storage_key: "org/o/original", storage_version_id: "v1", sha256: "a".repeat(64), mime_type: "video/quicktime" },
      { role: "proxy", derivative_id: D, storage_bucket: "evidence", storage_key: `derived/o/e/${D}.mp4`, storage_version_id: null, sha256: "b".repeat(64), mime_type: "video/mp4" },
    ];
  };
  const out = await viewerLinks({ env, storage: st.s, rpc }, { evidenceId: EV });
  assert.deepEqual(calls, [["open_in_viewer", { p_evidence: EV }]]);
  assert.equal(out.files.proxy.derivativeId, D);
  assert.equal(out.expiresInSeconds, VIEWER_TTL_SECONDS);
  assert.deepEqual(st.calls.map((c) => [c[1], c[2], c[4]]), [["org/o/original", "v1", 3600], [`derived/o/e/${D}.mp4`, null, 3600]]);
  await assert.rejects(viewerLinks({ env, storage: st.s, rpc }, { evidenceId: "x" }), (e: ApiError) => e.status === 400);
});

test("viewer refuses a storage location in another bucket", async () => {
  const rpc = async () => [{ role: "original", storage_bucket: "elsewhere", storage_key: "k", sha256: "a", mime_type: "x" }];
  await assert.rejects(viewerLinks({ env, storage: storage().s, rpc }, { evidenceId: EV }), (e: ApiError) => e.status === 503);
});

test("redacted copies are opened through record_derivative_access, with the recipient-facing file name", async () => {
  const st = storage();
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    assert.equal(fn, "record_derivative_access");
    assert.deepEqual(args, { p_derivative: D, p_action: "DOWNLOAD", p_reason: "Crown disclosure" });
    return [{ storage_bucket: "evidence", storage_key: `derived/o/e/${D}.mp4`, sha256: "c".repeat(64), mime_type: "video/mp4", filename: "door-redacted.mp4" }];
  };
  const out = await derivativeLink({ env, storage: st.s, rpc }, { derivativeId: D, action: "DOWNLOAD", reason: "Crown disclosure" });
  assert.equal(out.filename, "door-redacted.mp4");
  assert.match(String(st.calls[0][3]), /^attachment; filename="door-redacted.mp4"/);
  await assert.rejects(derivativeLink({ env, storage: st.s, rpc }, { derivativeId: D, action: "SEAL" }), /VIEW or DOWNLOAD/);
});
