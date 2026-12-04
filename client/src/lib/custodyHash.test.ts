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

// Version 2 fixtures: produced by Postgres 16 with private.custody_hash_input_v2 (timezone
// America/Toronto), including a system actor, a missing file hash, and a multi-byte note with a pipe.
const v2 = [
  { created_at: "2026-12-05T09:15:02.123456-05:00", prev_hash: null, chain_index: 0, actor_id: "11111111-1111-1111-1111-111111111111", actor_label: null, action: "INGEST_STARTED", note: "Upload started: cam.mp4 (1048576 bytes, video/mp4)", file_sha256: "a".repeat(64), hash: "740cb4e6d47c57e1badf0e9da2703e065317d7701c02d080bb769d72b9891def" },
  { created_at: "2026-12-05T09:16:00-05:00", prev_hash: "abc", chain_index: 1, actor_id: null, actor_label: "system:integrity-worker", action: "HASH_VERIFIED", note: null, file_sha256: "a".repeat(64), hash: "12be0dc826d8a4d3daca591d523c67fcebd2abba212a0aa66bd804d3453fa2cd" },
  { created_at: "2026-07-01T23:59:59.5-04:00", prev_hash: "def", chain_index: 2, actor_id: "22222222-2222-2222-2222-222222222222", actor_label: null, action: "DOWNLOAD", note: "Crown disclosure — R. c. Tremblay | é", file_sha256: null, hash: "275b1cd058c9193b50bbb42505966d2acf1657f913e723c68fd5ad90d55ffd57" },
];

test("version 2 hashes recompute exactly as Postgres computes them", async () => {
  for (const f of v2) {
    const entry = { evidence_id: base.evidence_id, ...f, hash_version: 2, hash_signature: f.hash };
    assert.equal(await sha256Hex(hashInput(entry)), f.hash, f.action);
  }
});

test("version 2 detects a changed file hash, a moved event and a relabelled actor", async () => {
  const e = { evidence_id: base.evidence_id, ...v2[1], hash_version: 2, hash_signature: v2[1].hash };
  assert.notEqual(await sha256Hex(hashInput({ ...e, file_sha256: "b".repeat(64) })), e.hash_signature);
  assert.notEqual(await sha256Hex(hashInput({ ...e, chain_index: 5 })), e.hash_signature);
  assert.notEqual(await sha256Hex(hashInput({ ...e, actor_label: "system:someone-else" })), e.hash_signature);
  const [check] = await verifyEntries([{ ...e, prev_hash: null, chain_index: 1 }]);
  assert.equal(check.linked, false, "an event claiming position 1 cannot start a chain");
});
