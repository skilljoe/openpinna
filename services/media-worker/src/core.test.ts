import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { processMediaJob, type MediaDb, type MediaJob, type MediaStore } from "./core.ts";

const job: MediaJob = {
  job_id: "j", claim: "c", kind: "redact", params: {}, attempts: 1, evidence_id: "e", org_id: "o", evidence_kind: "image", mime_type: "image/png",
  original_filename: "x.png", size_bytes: 3, storage_bucket: "evidence", storage_key: "org/o/original", storage_version_id: "v1", verified_sha256: "a".repeat(64),
  redaction_id: "r", redaction_spec: { version: 1, boxes: [{ id: "b", label: "face", source: "manual", keyframes: [{ x: 0, y: 0, w: 0.5, h: 0.5 }] }] },
};

function fakes(readSha: string) {
  const calls: unknown[][] = [];
  const db = new Proxy({}, { get: (_t, name: string) => async (...a: unknown[]) => { calls.push([name, ...a.slice(1)]); return name === "fail" ? (a[2] ? "failed" : "queued") : "id"; } }) as MediaDb;
  const store: MediaStore = {
    async download(_b, _k, version, dest) { calls.push(["download", version]); await writeFile(dest, "abc"); return { sha256: readSha, size: 3 }; },
    async upload(...a) { calls.push(["upload", ...a.slice(0, 2)]); },
    async remove(...a) { calls.push(["remove", ...a]); },
  };
  return { db, store, calls };
}

test("a stored file that no longer matches its verified hash is never processed, and the job fails at once", async () => {
  const { db, store, calls } = fakes("b".repeat(64));
  const logs: string[] = [];
  const exec = async () => { throw new Error("no tool may run"); };
  assert.equal(await processMediaJob(job, db, store, { exec }, (e) => logs.push(e)), "failed");
  assert.deepEqual(calls[0], ["download", "v1"], "the exact verified version is read");
  const fail = calls.find((c) => c[0] === "fail")!;
  assert.match(String(fail[1]), /no longer matches its verified SHA-256/);
  assert.equal(fail[2], true, "permanent");
  assert.ok(!calls.some((c) => c[0] === "startRedaction" || c[0] === "upload"));
  assert.ok(logs.includes("integrity_alert"));
});

test("a file uploaded but refused by the database is removed from storage again", async () => {
  const { store, calls } = fakes("a".repeat(64));
  const db = { ...Object.fromEntries(["startRedaction", "finish"].map((n) => [n, async () => {}])),
    recordRedaction: async () => { throw new Error("the redacted copy was made from bytes that do not match the verified original"); },
    fail: async (...a: unknown[]) => { calls.push(["fail", a[1], a[2]]); return "queued"; } } as unknown as MediaDb;
  const exec = async (_cmd: string, args: string[]) => { await writeFile(args[args.length - 1], "redacted"); return { stdout: Buffer.alloc(0), stderr: "" }; };
  assert.equal(await processMediaJob(job, db, store, { exec }, () => {}), "queued");
  const uploaded = calls.find((c) => c[0] === "upload")!;
  assert.match(String(uploaded[2]), /^derived\/o\/e\/[0-9a-f-]{36}\.png$/);
  assert.deepEqual(calls.find((c) => c[0] === "remove"), ["remove", "evidence", uploaded[2]]);
  assert.equal(calls.find((c) => c[0] === "fail")![2], false, "retried, not permanent");
});

test("an invalid specification fails permanently before anything is rendered", async () => {
  const { db, store, calls } = fakes("a".repeat(64));
  const exec = async () => { throw new Error("no tool may run"); };
  await processMediaJob({ ...job, redaction_spec: { version: 1 } as never }, db, store, { exec }, () => {});
  const fail = calls.find((c) => c[0] === "fail")!;
  assert.match(String(fail[1]), /removes nothing/);
  assert.equal(fail[2], true);
});
