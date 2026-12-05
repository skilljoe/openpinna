// End-to-end, phase 2: legal holds that lock the stored file, disposal with two approvers that
// really deletes every stored version (through a GOVERNANCE Object Lock), and Crown disclosure
// through the evidence service role, ending in a signed manifest checked by the same code the
// public verifier and the offline tool use. Started by tests/e2e/run.sh after evidence-flow.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { CreateBucketCommand, GetObjectLegalHoldCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectRetentionCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { awsStorage, type Deps } from "../../api/_lib/evidence.ts";
import { processOne } from "../../shared/integrity-core.ts";
import { carryOutDisposal, disclosureFile, disclosureManifest, exportManifest, openDisclosure, placeHold, releaseHold, serviceFromQuery, signerFromEnv, type GovernanceDeps, type RecipientDeps } from "../../api/_lib/governance.ts";
import { verifyManifest } from "../../shared/custody.ts";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BUCKET, DB_URL, browserUpload, custody, env, evidenceRow, memberRpc, objectStore, pool, s3, workerDb } from "./helpers.ts";

const ORG = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const INV = "33333333-3333-3333-3333-333333333333";
const ADMIN = "44444444-4444-4444-4444-444444444444";
const ADMIN2 = "55555555-5555-5555-5555-555555555555";
const AUDITOR = "66666666-6666-6666-6666-666666666666";
const CASE = "c0000000-0000-0000-0000-0000000000f2";

// The API's service connection: a login role that is only a member of evidence_service.
const serviceUrl = DB_URL.replace("postgresql://postgres@", "postgresql://e2e_service@");
let servicePool: pg.Pool;
const signer = signerFromEnv({ EVIDENCE_SIGNING_KEY: randomBytes(32).toString("base64") });
const storage = awsStorage(s3);

const member = (userId: string): GovernanceDeps => ({ env, storage, rpc: memberRpc(userId), service: serviceFromQuery(async (sql, args) => (await servicePool.query(sql, args)).rows), signer });
const recipient = (): RecipientDeps => ({ service: serviceFromQuery(async (sql, args) => (await servicePool.query(sql, args)).rows), storage, signer, ip: "203.0.113.7", userAgent: "e2e-recipient" });

async function verifiedUpload(name: string, bytes = 4096) {
  const deps: Deps = { env, storage, rpc: memberRpc(INV) };
  const file = randomBytes(bytes);
  const { evidenceId } = await browserUpload(deps, file, name, "video/mp4", undefined, CASE);
  assert.equal(await processOne(workerDb, objectStore, { bucket: BUCKET, log: () => {} }), true);
  const row = await evidenceRow(evidenceId);
  assert.equal(row.status, "verified");
  return { evidenceId, file, row };
}

// Closes the case and moves its closure back past the retention period (test-only, as superuser:
// clients cannot set closed_at, and the trigger keeps the first closure date).
async function closeCaseLongAgo() {
  await pool.query("update public.cases set status = 'closed' where id = $1", [CASE]);
  const c = await pool.connect();
  try {
    await c.query("begin"); await c.query("set local session_replication_role = replica");
    await c.query("update public.cases set closed_at = now() - interval '400 days' where id = $1", [CASE]); await c.query("commit");
  } finally { c.release(); }
}
const reopenCase = () => pool.query("update public.cases set status = 'open' where id = $1", [CASE]);

const legalHold = async (key: string, versionId: string) => (await s3.send(new GetObjectLegalHoldCommand({ Bucket: BUCKET, Key: key, VersionId: versionId }))).LegalHold?.Status;

before(async () => {
  await s3.send(new CreateBucketCommand({ Bucket: BUCKET, ObjectLockEnabledForBucket: true })).catch((e) => { if (!/BucketAlreadyOwnedByYou|BucketAlreadyExists/.test(e.name)) throw e; });
  await pool.query("do $$ begin if not exists (select 1 from pg_roles where rolname = 'e2e_service') then create role e2e_service login; end if; end $$");
  await pool.query("grant evidence_service to e2e_service");
  servicePool = new pg.Pool({ connectionString: serviceUrl, max: 2 });
  await pool.query(`insert into auth.users (id) values ($1), ($2), ($3), ($4)`, [INV, ADMIN, ADMIN2, AUDITOR]);
  await pool.query(`insert into public.organizations (id, name) values ($1, 'E2E Regional Police')`, [ORG]);
  await pool.query(`insert into public.memberships values ($1, $2, 'investigator'), ($1, $3, 'admin'), ($1, $4, 'admin'), ($1, $5, 'auditor')`, [ORG, INV, ADMIN, ADMIN2, AUDITOR]);
  await pool.query(`insert into public.cases (id, org_id, case_number, title, created_by) values ($1, $2, 'E2E-2', 'Governance case', $3)`, [CASE, ORG, INV]);
});
after(async () => { await servicePool.end(); await pool.end(); });

test("the service role can only call the service functions", async () => {
  const direct = new pg.Client({ connectionString: serviceUrl });
  await direct.connect();
  try {
    await assert.rejects(direct.query("select * from public.evidence_items"), /permission denied/);
    await assert.rejects(direct.query("select * from public.disclosure_packages"), /permission denied/);
    await assert.rejects(direct.query("select * from worker.claim_integrity_job()"), /permission denied/);
  } finally { await direct.end(); }
});

test("a legal hold locks the stored file, stops deletion even by the disposal path, and releases cleanly", async () => {
  const { evidenceId, row } = await verifiedUpload("held.mp4");
  const out = await placeHold(member(INV), { evidenceId, reason: "Civil claim filed", authority: "Court file CV-26-0001" });
  assert.deepEqual(out.storage, { applied: 1, pending: 0, errors: [] });
  assert.equal(await legalHold(row.storage_path, row.storage_version_id), "ON");
  assert.equal((await evidenceRow(evidenceId)).storage_hold_applied, true);
  assert.equal((await custody(evidenceId)).find((e) => e.action === "HOLD_PLACED")?.actor_id, INV);
  assert.equal((await custody(evidenceId)).at(-1).actor_label, "system:storage-service");

  // Storage itself refuses to delete a held version, even with the governance bypass.
  await assert.rejects(s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: row.storage_path, VersionId: row.storage_version_id, BypassGovernanceRetention: true })));

  // Only an admin can release it.
  const holdId = out.holdId;
  await assert.rejects(releaseHold(member(INV), { holdId, reason: "Claim settled" }), /admin/i);
  const released = await releaseHold(member(ADMIN), { holdId, reason: "Claim settled" });
  assert.equal(released.storage?.applied, 1);
  assert.equal(await legalHold(row.storage_path, row.storage_version_id), "OFF");
  assert.equal((await custody(evidenceId)).some((e) => e.action === "HOLD_RELEASED"), true);
});

test("disposal needs an expired schedule and two other approvers, deletes every stored version, and keeps the record", async () => {
  const { evidenceId, row } = await verifiedUpload("dispose-me.mp4");
  // AWS applies the bucket's default GOVERNANCE retention to every original; do the same here.
  await s3.send(new PutObjectRetentionCommand({ Bucket: BUCKET, Key: row.storage_path, VersionId: row.storage_version_id, Retention: { Mode: "GOVERNANCE", RetainUntilDate: new Date(Date.now() + 3650 * 86_400_000) } }));
  await assert.rejects(s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: row.storage_path, VersionId: row.storage_version_id })), "the lock stops an ordinary delete");

  const policy = (await pool.query(`insert into public.retention_policies (org_id, name, offence_category, retention_days, created_by) values ($1, 'Summary, 1 year', 'Summary conviction', 365, $2) returning id`, [ORG, ADMIN])).rows[0].id;
  await member(ADMIN).rpc("set_case_retention", { p_case: CASE, p_policy: policy });
  await assert.rejects(member(ADMIN).rpc("request_disposition", { p_evidence: evidenceId, p_reason: "Schedule period ended" }), "an open case has no end date yet");

  await closeCaseLongAgo();
  try {

  const requestId = String(await member(ADMIN).rpc("request_disposition", { p_evidence: evidenceId, p_reason: "Schedule period ended" }));
  await assert.rejects(member(ADMIN).rpc("decide_disposition", { p_request: requestId, p_approve: true, p_note: null }), "the requester cannot approve");
  await assert.rejects(carryOutDisposal(member(ADMIN), { requestId }), /approv/i);
  assert.equal(await member(ADMIN2).rpc("decide_disposition", { p_request: requestId, p_approve: true, p_note: "Checked the schedule" }), "pending");
  await assert.rejects(carryOutDisposal(member(ADMIN), { requestId }), /approv/i);
  assert.equal(await member(AUDITOR).rpc("decide_disposition", { p_request: requestId, p_approve: true, p_note: null }), "approved");
  await assert.rejects(carryOutDisposal(member(AUDITOR), { requestId }), /admin/i);

  const out = await carryOutDisposal(member(ADMIN), { requestId });
  assert.equal(out.status, "disposed");
  assert.ok(out.versionsDeleted >= 1);
  await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: row.storage_path })));
  const left = await s3.send(new ListObjectVersionsCommand({ Bucket: BUCKET, Prefix: row.storage_path }));
  assert.equal((left.Versions ?? []).length + (left.DeleteMarkers ?? []).length, 0, "no version or delete marker remains");

  const after = await evidenceRow(evidenceId);
  assert.equal(after.status, "disposed");
  assert.equal(after.verified_sha256, row.verified_sha256, "the record keeps its fingerprint");
  const events = await custody(evidenceId);
  const disposed = events.at(-1);
  assert.equal(disposed.action, "DISPOSED");
  assert.match(disposed.note, new RegExp(requestId));
  assert.deepEqual(events.filter((e) => e.action === "DISPOSITION_APPROVED").map((e) => e.actor_id).sort(), [ADMIN2, AUDITOR].sort());

  // The custody chain still verifies after disposal, through the signed manifest.
  const manifest = await exportManifest(member(AUDITOR), { caseId: CASE, evidenceIds: [evidenceId] });
  const report = await verifyManifest(manifest);
  assert.equal(report.signature, "valid");
  assert.equal(report.items[0].chain_intact, true);
  } finally { await reopenCase(); }
});

test("a hold placed after approval stops the disposal at the last moment", async () => {
  const { evidenceId, row } = await verifiedUpload("late-hold.mp4");
  await closeCaseLongAgo();
  try {
  const requestId = String(await member(ADMIN).rpc("request_disposition", { p_evidence: evidenceId, p_reason: "Schedule period ended" }));
  await member(ADMIN2).rpc("decide_disposition", { p_request: requestId, p_approve: true, p_note: null });
  await member(AUDITOR).rpc("decide_disposition", { p_request: requestId, p_approve: true, p_note: null });
  await placeHold(member(INV), { evidenceId, reason: "New appeal filed" });
  await assert.rejects(carryOutDisposal(member(ADMIN), { requestId }), /hold/i);
  assert.equal((await evidenceRow(evidenceId)).status, "verified");
  await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: row.storage_path }));
  } finally { await reopenCase(); }
});

test("a Crown disclosure link gives the recipient exact originals, logs every access, and its manifest verifies", async () => {
  const a = await verifiedUpload("disclose-a.mp4", 70_000);
  const b = await verifiedUpload("disclose-b.mp4", 12_000);
  const expires = new Date(Date.now() + 14 * 86_400_000).toISOString();
  const rows = await member(INV).rpc("create_disclosure_package", {
    p_case: CASE, p_title: "Disclosure E2E-2", p_recipient_name: "A. Crown", p_recipient_org: "Crown Attorney's Office", p_recipient_email: "crown@example.org",
    p_purpose: "Crown disclosure, R. v. Example", p_expires_at: expires, p_evidence: [a.evidenceId, b.evidenceId],
  }) as { package_id: string; token: string }[];
  const { package_id, token } = rows[0];
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const stored = (await pool.query("select token_hash from public.disclosure_packages where id = $1", [package_id])).rows[0].token_hash;
  assert.notEqual(stored, token, "only a hash of the token is stored");

  const opened = await openDisclosure(recipient(), { token }) as { items: { evidence_id: string; sha256: string }[]; recipient_name: string };
  assert.equal(opened.recipient_name, "A. Crown");
  assert.deepEqual(opened.items.map((i) => i.sha256).sort(), [a.row.verified_sha256, b.row.verified_sha256].sort());

  const file = await disclosureFile(recipient(), { token, evidenceId: a.evidenceId, action: "DOWNLOAD" });
  const got = Buffer.from(await (await fetch(file.url)).arrayBuffer());
  assert.equal(createHash("sha256").update(got).digest("hex"), a.row.verified_sha256, "the recipient receives the exact original");
  const opens = (await custody(a.evidenceId)).filter((e) => e.action === "DISCLOSURE_OPENED");
  assert.equal(opens.length, 1);
  assert.equal(opens[0].actor_label, "system:disclosure-portal");
  assert.match(opens[0].note, new RegExp(package_id));
  assert.doesNotMatch(opens[0].note, /A\. Crown/, "custody names the package, not the recipient");

  const manifest = await disclosureManifest(recipient(), { token });
  const report = await verifyManifest(manifest, { [a.evidenceId]: createHash("sha256").update(got).digest("hex") });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.signature, "valid");
  assert.equal(report.key_id, signer!.keyId);
  // The open command-line tool reaches the same verdict offline, from the files on disk.
  const dir = await mkdtemp(join(tmpdir(), "openpinna-verify-"));
  try {
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    await writeFile(join(dir, "disclose-a.mp4"), got);
    const cli = (extra: string[]) => promisify(execFile)(process.execPath, ["--experimental-strip-types", "tools/verify-manifest.ts", join(dir, "manifest.json"), join(dir, "disclose-a.mp4"), ...extra]);
    const ok = await cli(["--key-id", signer!.keyId]);
    assert.match(ok.stdout, /PASS/);
    await assert.rejects(cli(["--key-id", "0000000000000000"]), "a different publisher key fails");
    const altered = Buffer.from(got); altered[100] ^= 1;
    await writeFile(join(dir, "disclose-a.mp4"), altered);
    await assert.rejects(cli([]), "an altered file fails");
  } finally { await rm(dir, { recursive: true, force: true }); }

  // A single changed byte in the manifest breaks the signature.
  const forged = structuredClone(manifest); forged.items[0].verified_sha256 = "0".repeat(64);
  assert.equal((await verifyManifest(forged)).signature, "invalid");

  const log = (await pool.query("select action, ip::text, user_agent from public.disclosure_access_log where package_id = $1 order by created_at", [package_id])).rows;
  assert.deepEqual(log.map((l) => l.action), ["opened", "downloaded", "manifest"]);
  assert.ok(log.every((l) => l.ip.startsWith("203.0.113.7") && l.user_agent === "e2e-recipient"));

  // Revoked: the same link stops working at once, with one message for every failure.
  await member(INV).rpc("revoke_disclosure_package", { p_package: package_id, p_reason: "Sent to the wrong office" });
  await assert.rejects(openDisclosure(recipient(), { token }), /invalid, expired or revoked/);
  await assert.rejects(openDisclosure(recipient(), { token: token.slice(0, -1) + (token.endsWith("A") ? "B" : "A") }), /invalid, expired or revoked/);
});
