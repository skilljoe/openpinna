// Fixtures were produced by Postgres 16 running the migration with timezone America/Toronto,
// using to_json(created_at), which is how the API returns timestamps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalTimestamp, sha256Hex, hashInput, verifyEntries } from "./custodyHash.ts";

const base = { evidence_id: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee", actor_id: "11111111-1111-1111-1111-111111111111", action: "VIEW" };
const fixtures = [
  { created_at: "2026-12-03T23:24:18.008268-05:00", prev_hash: null, note: null, hash: "ec6a01bb9076fc8603897e8b89786faa3e5c0cef061342b35257c44e8f4afb8f" },
  { created_at: "2026-07-01T19:59:59-04:00", prev_hash: "abc", note: "note | with pipe", hash: "8f043dee428f9aef0df39588723c34a1d45cd8364f0497aee296a94404a6b315" },
  { created_at: "2026-12-31T23:00:00.5-05:00", prev_hash: "def", note: "", hash: "0d2d13131e3bbdaa6b7490a553f83a431dba71ff1daf3d67d9fa5ea799767397" },
];

test("canonical timestamps match the database form", () => {
  assert.equal(canonicalTimestamp("2026-12-03T23:24:18.008268-05:00"), "2026-12-04T04:24:18.008268Z");
  assert.equal(canonicalTimestamp("2026-07-01T19:59:59-04:00"), "2026-07-01T23:59:59.000000Z");
  assert.equal(canonicalTimestamp("2026-12-31T23:00:00.5-05:00"), "2027-01-01T04:00:00.500000Z");
  assert.equal(canonicalTimestamp("2026-12-04 04:24:18.1+00"), "2026-12-04T04:24:18.100000Z");
  assert.throws(() => canonicalTimestamp("yesterday"));
});

test("recomputed hashes equal Postgres hashes", async () => {
  for (const f of fixtures) {
    assert.equal(await sha256Hex(hashInput({ ...base, ...f, hash_signature: f.hash })), f.hash);
  }
});

test("verifyEntries flags a tampered field and a broken link", async () => {
  const first = { ...base, ...fixtures[0], hash_signature: fixtures[0].hash };
  const ok = await verifyEntries([first]);
  assert.deepEqual(ok, [{ linked: true, hashMatches: true }]);
  const tampered = await verifyEntries([{ ...first, action: "DOWNLOAD" }]);
  assert.equal(tampered[0].hashMatches, false);
  const broken = await verifyEntries([first, { ...base, ...fixtures[1], hash_signature: fixtures[1].hash }]);
  assert.equal(broken[1].linked, false);
});
