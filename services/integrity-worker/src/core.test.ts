import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hashStream, processJob, processOne, run, versionLabel, type Db, type Job, type ObjectStore } from "../../../shared/integrity-core.ts";

const job: Job = { job_id: "j1", evidence_id: "e1", storage_bucket: "evidence", storage_key: "org/o/case/c/evidence/e1/original", expected_sha256: "x", expected_size: 6, attempts: 1 };
async function* chunks(...parts: string[]) { for (const p of parts) yield new TextEncoder().encode(p); }

function fakeDb(jobs: Job[]) {
  const recorded: unknown[][] = [];
  const db: Db = {
    async claim() { return jobs.shift() ?? null; },
    async record(...args) { recorded.push(args); return args[4] ? "verifying" : "verified"; },
  };
  return { db, recorded };
}

test("hashStream hashes across chunk boundaries and counts bytes", async () => {
  const out = await hashStream(chunks("hel", "lo ", "world"));
  assert.equal(out.sha256, createHash("sha256").update("hello world").digest("hex"));
  assert.equal(out.size, 11);
});

test("versionLabel prefers a real version id and marks ETags", () => {
  assert.equal(versionLabel({ versionId: "3HL4kqtJlcpXroDTDmJ", etag: '"abc"' }), "3HL4kqtJlcpXroDTDmJ");
  assert.equal(versionLabel({ versionId: "null", etag: '"abc"' }), "etag:abc");
  assert.equal(versionLabel({ versionId: null, etag: null }), null);
});

test("processOne records the hash of the bytes in storage", async () => {
  const { db, recorded } = fakeDb([{ ...job }]);
  const opened: string[] = [];
  const store: ObjectStore = { async open(b, k) { opened.push(`${b}/${k}`); return { body: chunks("abc", "def"), versionId: "v1", etag: null }; } };
  assert.equal(await processOne(db, store, { bucket: "evidence", log: () => {} }), true);
  assert.deepEqual(opened, ["evidence/org/o/case/c/evidence/e1/original"]);
  assert.deepEqual(recorded[0], ["j1", createHash("sha256").update("abcdef").digest("hex"), 6, "v1", null]);
  assert.equal(await processOne(db, store, { bucket: "evidence", log: () => {} }), false, "empty queue");
});

test("processOne reports a storage failure as an error, never as a hash", async () => {
  const { db, recorded } = fakeDb([{ ...job }]);
  const store: ObjectStore = { async open() { const e = new Error("The specified key does not exist."); e.name = "NoSuchKey"; throw e; } };
  const logs: string[] = [];
  await processOne(db, store, { bucket: "evidence", log: (event) => logs.push(event) });
  assert.deepEqual(recorded[0], ["j1", null, null, null, "NoSuchKey: The specified key does not exist."]);
  assert.deepEqual(logs, ["integrity_error"]);
});

test("processOne refuses to read from any bucket but its own", async () => {
  const { db, recorded } = fakeDb([{ ...job, storage_bucket: "someone-elses-bucket" }]);
  let opened = false;
  const store: ObjectStore = { async open() { opened = true; return { body: chunks(""), versionId: null, etag: null }; } };
  await processOne(db, store, { bucket: "evidence", log: () => {} });
  assert.equal(opened, false);
  assert.match(String(recorded[0][4]), /someone-elses-bucket/);
});

test("processOne fails a stream that breaks halfway instead of recording a partial hash", async () => {
  const { db, recorded } = fakeDb([{ ...job }]);
  async function* broken() { yield new Uint8Array([1, 2, 3]); throw new Error("socket hang up"); }
  const store: ObjectStore = { async open() { return { body: broken(), versionId: "v", etag: null }; } };
  await processOne(db, store, { bucket: "evidence", log: () => {} });
  assert.equal(recorded[0][1], null);
  assert.match(String(recorded[0][4]), /socket hang up/);
});

test("run drains the queue and stops when aborted", async () => {
  const { db, recorded } = fakeDb([{ ...job, job_id: "a" }, { ...job, job_id: "b" }]);
  const store: ObjectStore = { async open() { return { body: chunks("x"), versionId: null, etag: '"e"' }; } };
  const controller = new AbortController();
  const wake = () => new Promise<void>((resolve) => { setTimeout(() => { controller.abort(); resolve(); }, 10); });
  await run(db, store, { bucket: "evidence", log: () => {}, signal: controller.signal, pollMs: 50, wake });
  assert.deepEqual(recorded.map((r) => r[0]), ["a", "b"]);
});

test("processJob hands the job back when its time budget runs out", async () => {
  const recorded: unknown[] = [];
  const released: string[] = [];
  const db: Db = { async claim() { return null; }, async record(...a) { recorded.push(a); return "verified"; }, async release(id) { released.push(id); } };
  async function* slow() { yield new Uint8Array(1); await new Promise((r) => setTimeout(r, 30)); yield new Uint8Array(1); }
  const store: ObjectStore = { async open() { return { body: slow(), versionId: null, etag: null }; } };
  const out = await processJob(db, store, { ...job }, { bucket: "evidence", log: () => {}, deadline: Date.now() + 10 });
  assert.equal(out, null);
  assert.deepEqual(released, ["j1"]);
  assert.equal(recorded.length, 0, "no result is recorded for a partial read");
});
