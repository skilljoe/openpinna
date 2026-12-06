// End-to-end, phase 3: the real media worker code with real ffmpeg, poppler and pdf-lib, against the
// real schema and an S3-compatible store. Checks the pixels and samples of every redacted copy (black
// inside each box, the picture untouched outside it, silence or tone in audio ranges, no text left in
// a redacted PDF), playback copies, document text and search, a transcript (from a stand-in for
// whisper.cpp that writes whisper.cpp's JSON; the real model runs in .github/workflows/media-worker.yml),
// disclosure of a redacted copy checked by the manifest verifier, and disposal of every derived file.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { CreateBucketCommand, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import type { Readable } from "node:stream";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { awsStorage, type Deps } from "../../api/_lib/evidence.ts";
import { processOne } from "../../shared/integrity-core.ts";
import { carryOutDisposal, disclosureFile, disclosureManifest, serviceFromQuery, signerFromEnv, type GovernanceDeps, type RecipientDeps } from "../../api/_lib/governance.ts";
import { verifyManifest } from "../../shared/custody.ts";
import { processMediaJob, type Tools } from "../../services/media-worker/src/core.ts";
import { fileSha256, makeS3, pgMediaDb, s3MediaStore, spawnExec } from "../../services/media-worker/src/adapters.ts";
import { BUCKET, DB_URL, S3_ENDPOINT, browserUpload, custody, env, evidenceRow, memberRpc, objectStore, pool, s3, workerDb } from "./helpers.ts";

const run = promisify(execFile);
const ORG = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const INV = "77777777-7777-7777-7777-777777777777";
const VIEWER = "88888888-8888-8888-8888-888888888888";
const ADMIN = "99999999-9999-9999-9999-999999999991";
const ADMIN2 = "99999999-9999-9999-9999-999999999992";
const AUDITOR = "99999999-9999-9999-9999-999999999993";
const CASE = "c0000000-0000-0000-0000-0000000000f3";

let dir: string;
let mediaPool: pg.Pool;
let servicePool: pg.Pool;
let tools: Tools;
const storage = awsStorage(s3);
const signer = signerFromEnv({ EVIDENCE_SIGNING_KEY: randomBytes(32).toString("base64") });
const store = s3MediaStore(makeS3({ region: "ca-central-1", endpoint: S3_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } }));
const service = () => serviceFromQuery(async (sql, args) => (await servicePool.query(sql, args)).rows);
const member = (userId: string): GovernanceDeps => ({ env, storage, rpc: memberRpc(userId), service: service(), signer });
const logs: { event: string; fields: Record<string, unknown> }[] = [];
const log = (event: string, fields: Record<string, unknown>) => { logs.push({ event, fields }); };

async function ff(...args: string[]) { await run("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args]); }
async function upload(path: string, name: string, mime: string) {
  const deps: Deps = { env, storage, rpc: memberRpc(INV) };
  const { evidenceId } = await browserUpload(deps, await readFile(path), name, mime, undefined, CASE);
  assert.equal(await processOne(workerDb, objectStore, { bucket: BUCKET, log: () => {} }), true);
  assert.equal((await evidenceRow(evidenceId)).status, "verified");
  return evidenceId;
}
// Claims and processes jobs of one kind until none is left; returns the outcomes.
async function work(kind: string) {
  const db = pgMediaDb(mediaPool);
  const out: string[] = [];
  for (let job = await db.claim([kind]); job; job = await db.claim([kind])) out.push(await processMediaJob(job, db, store, tools, log));
  return out;
}
async function fetchObject(key: string, file: string) {
  const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const bytes = Buffer.from(await (res.Body as Readable & { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray());
  await writeFile(file, bytes);
  return bytes;
}
async function pixel(file: string, x: number, y: number, at?: number): Promise<number[]> {
  const seek = at === undefined ? [] : ["-ss", String(at)];
  const { stdout } = await run("ffmpeg", ["-v", "error", ...seek, "-i", file, "-frames:v", "1", "-vf", `format=rgb24,crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer" } as never);
  return Array.from(stdout as unknown as Buffer);
}
const isBlack = (p: number[]) => p.every((v) => v < 24);
// Peak level and zero crossings per second of the first audio stream between two times.
async function audioStats(file: string, from: number, to: number) {
  const { stdout } = await run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ss", String(from), "-t", String(to - from), "-ac", "1", "-ar", "48000", "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 64 * 1024 ** 2 } as never);
  const buf = stdout as unknown as Buffer;
  let peak = 0, crossings = 0, prev = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const v = buf.readInt16LE(i) / 32768;
    peak = Math.max(peak, Math.abs(v));
    if (i && (v >= 0) !== (prev >= 0)) crossings++;
    prev = v;
  }
  return { peak, perSecond: crossings / 2 / (to - from) };
}
const derivatives = async (evidenceId: string) => (await pool.query("select * from public.derivatives where evidence_id = $1 order by created_at", [evidenceId])).rows;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "openpinna-media-e2e-"));
  await s3.send(new CreateBucketCommand({ Bucket: BUCKET, ObjectLockEnabledForBucket: true })).catch((e) => { if (!/BucketAlreadyOwnedByYou|BucketAlreadyExists/.test(e.name)) throw e; });
  for (const [role, grant] of [["e2e_media", "media_worker"], ["e2e_service", "evidence_service"]]) {
    await pool.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} login; end if; end $$`);
    await pool.query(`grant ${grant} to ${role}`);
  }
  mediaPool = new pg.Pool({ connectionString: DB_URL.replace("postgresql://postgres@", "postgresql://e2e_media@"), max: 2 });
  servicePool = new pg.Pool({ connectionString: DB_URL.replace("postgresql://postgres@", "postgresql://e2e_service@"), max: 2 });
  await pool.query(`insert into auth.users (id) values ($1), ($2), ($3), ($4), ($5)`, [INV, VIEWER, ADMIN, ADMIN2, AUDITOR]);
  await pool.query(`insert into public.organizations (id, name) values ($1, 'E2E Media Police')`, [ORG]);
  await pool.query(`insert into public.memberships values ($1, $2, 'investigator'), ($1, $3, 'viewer'), ($1, $4, 'admin'), ($1, $5, 'admin'), ($1, $6, 'auditor')`, [ORG, INV, VIEWER, ADMIN, ADMIN2, AUDITOR]);
  await pool.query(`insert into public.cases (id, org_id, case_number, title, created_by) values ($1, $2, 'E2E-3', 'Media case', $3)`, [CASE, ORG, INV]);
  // The earlier test files uploaded random bytes labelled as video; their queued jobs are not this file's work.
  await pool.query("update private.media_jobs set status = 'cancelled', finished_at = now() where org_id <> $1 and status = 'queued'", [ORG]);

  // A stand-in for whisper-cli: checks it was given a 16 kHz mono WAV and writes whisper.cpp's -ojf JSON.
  const fake = join(dir, "fake-whisper.sh");
  await writeFile(fake, `#!/bin/sh
set -e
while [ $# -gt 0 ]; do case "$1" in -of) OF="$2"; shift;; -f) WAV="$2"; shift;; -l) LANG_ARG="$2"; shift;; esac; shift; done
ffprobe -v error -show_entries stream=sample_rate,channels -of csv=p=0 "$WAV" | grep -q '^16000,1$'
echo "$LANG_ARG" > "$OF.lang"
cat > "$OF.json" <<'JSON'
{"result":{"language":"fr"},"transcription":[
 {"offsets":{"from":0,"to":1500},"text":" Bonjour, ici l'agente Tremblay.","tokens":[{"text":"[_BEG_]","p":1,"offsets":{"from":0,"to":0}},{"text":" Bonjour,","p":0.91,"offsets":{"from":0,"to":600}},{"text":" ici","p":0.88,"offsets":{"from":600,"to":800}},{"text":" l'agente","p":0.7,"offsets":{"from":800,"to":1200}},{"text":" Tremblay.","p":0.95,"offsets":{"from":1200,"to":1500}}]},
 {"offsets":{"from":1500,"to":3000},"text":" Le véhicule suspect est un camion bleu.","tokens":[]}]}
JSON
`);
  await chmod(fake, 0o755);
  const model = join(dir, "ggml-test.bin");
  await writeFile(model, "not a real model; the real one runs in CI");
  tools = { exec: spawnExec, whisper: { bin: fake, model, modelName: "test-model", modelSha256: await fileSha256(model), engine: "whisper.cpp test-stand-in", threads: 1 }, tesseract: null };
});
after(async () => { await mediaPool.end(); await servicePool.end(); await pool.end(); await rm(dir, { recursive: true, force: true }); });

let videoId: string, audioId: string, pdfId: string, photoId: string;

test("verified video, audio and photos get playback copies, thumbnails and waveforms, recorded in custody", async () => {
  await ff("-f", "lavfi", "-i", "color=c=0x3366cc:s=640x480:r=25:d=4", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-metadata", "title=Unit 4410, Const. Example", join(dir, "door.mov"));
  await ff("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3", "-af", "volume=0.5", join(dir, "radio.wav"));
  await ff("-f", "lavfi", "-i", "color=c=0x3366cc:s=320x240:d=1", "-frames:v", "1", join(dir, "scene.jpg"));
  videoId = await upload(join(dir, "door.mov"), "door.mov", "video/quicktime");
  audioId = await upload(join(dir, "radio.wav"), "radio.wav", "audio/wav");
  photoId = await upload(join(dir, "scene.jpg"), "scene.jpg", "image/jpeg");

  assert.deepEqual(await work("proxy"), ["done", "done", "done"]);
  const [proxy, thumb] = await derivatives(videoId);
  assert.equal(proxy.kind, "proxy");
  assert.equal(proxy.mime_type, "video/mp4");
  assert.equal(thumb.kind, "thumbnail");
  assert.equal(proxy.source_sha256, (await evidenceRow(videoId)).verified_sha256);
  const file = join(dir, "proxy.mp4");
  const bytes = await fetchObject(proxy.storage_key, file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), proxy.sha256, "the recorded hash is the stored file's");
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", file]);
  assert.deepEqual(stdout.trim().split("\n").sort(), ["aac", "h264"]);

  const info = (await pool.query("select * from public.media_info where evidence_id = $1", [videoId])).rows[0];
  assert.equal(info.width, 640);
  assert.equal(Number(info.duration_seconds), 4);
  assert.ok(info.waveform.length > 100 && Math.max(...info.waveform) > 0.1);
  const audioDerived = await derivatives(audioId);
  assert.deepEqual(audioDerived.map((d) => [d.kind, d.mime_type]), [["proxy", "audio/mp4"]]);
  assert.deepEqual((await derivatives(photoId)).map((d) => d.kind), ["thumbnail"], "a JPEG needs no playback copy, only a thumbnail");
  const events = (await custody(videoId)).filter((e) => e.action === "DERIVATIVE_CREATED");
  assert.equal(events.length, 2);
  assert.ok(events.every((e) => e.actor_label === "system:media-worker"));

  const opened = await memberRpc(VIEWER)("open_in_viewer", { p_evidence: videoId }) as { role: string }[];
  assert.deepEqual(opened.map((r) => r.role).sort(), ["original", "proxy", "thumbnail"]);
});

test("PDF text is read for search, and search finds it accent-insensitively only for members who can open the item", async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const p1 = pdf.addPage([612, 792]);
  p1.drawText("Witness statement of J. Doe", { x: 72, y: 700, size: 18, font });
  p1.drawText("Home address: 123 CONFIDENTIAL Street", { x: 72, y: 600, size: 14, font });
  pdf.addPage([612, 792]).drawText("Le vehicule etait stationne pres de l'ecole.", { x: 72, y: 700, size: 14, font });
  pdf.setAuthor("Det. Example, Unit 12");
  await writeFile(join(dir, "statement.pdf"), await pdf.save());
  pdfId = await upload(join(dir, "statement.pdf"), "statement.pdf", "application/pdf");
  assert.deepEqual(await work("extract_text"), ["done"]);
  const pages = (await pool.query("select page, method, text from public.document_texts where evidence_id = $1 order by page", [pdfId])).rows;
  assert.equal(pages.length, 2);
  assert.match(pages[0].text, /CONFIDENTIAL Street/);
  assert.equal(pages[0].method, "text-layer");
  const hits = await memberRpc(VIEWER)("search_evidence", { p_query: "véhicule école", p_case: CASE, p_limit: 10 }) as { evidence_id: string; page: number }[];
  assert.deepEqual(hits.map((h) => [h.evidence_id, h.page]), [[pdfId, 2]]);
  await pool.query(`insert into auth.users (id) values ('99999999-9999-9999-9999-999999999999')`);
  const outsider = await memberRpc("99999999-9999-9999-9999-999999999999")("search_evidence", { p_query: "vehicule", p_case: null, p_limit: 10 }) as unknown[];
  assert.equal(outsider.length, 0);
});

test("a requested transcript is recorded with its engine, model hash and language, and is searchable", async () => {
  await memberRpc(INV)("request_transcription", { p_evidence: audioId, p_language: "auto" });
  assert.deepEqual(await work("transcribe"), ["done"]);
  const t = (await pool.query("select * from public.transcripts where evidence_id = $1", [audioId])).rows[0];
  assert.equal(t.language, "fr");
  assert.equal(t.model_sha256, tools.whisper!.modelSha256);
  assert.equal(t.segment_count, 2);
  const seg = (await pool.query("select * from public.transcript_segments where transcript_id = $1 order by idx", [t.id])).rows;
  assert.deepEqual(seg[0].words.map((w: { w: string }) => w.w), ["Bonjour,", "ici", "l'agente", "Tremblay."]);
  const ev = (await custody(audioId)).find((e) => e.action === "TRANSCRIBED");
  assert.match(ev.note, /Machine transcript version 1 \(French\) made by whisper\.cpp test-stand-in with model test-model .*Not yet reviewed by a person\./);
  const hits = await memberRpc(VIEWER)("search_evidence", { p_query: "camion", p_case: CASE, p_limit: 10 }) as { source: string; start_ms: number }[];
  assert.deepEqual(hits.map((h) => [h.source, h.start_ms]), [["transcript", 1500]]);
});

test("a video redaction blacks out a moving box, mutes audio, strips metadata and leaves the original untouched", async () => {
  const spec = {
    version: 1,
    boxes: [{ id: "face-1", label: "face", source: "manual", start: 0, end: 3, keyframes: [{ t: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { t: 2, x: 0.6, y: 0.6, w: 0.3, h: 0.3 }] }],
    audio: [{ start: 1, end: 2, mode: "mute" }],
  };
  const before = await evidenceRow(videoId);
  const rid = String(await memberRpc(INV)("save_redaction", { p_evidence: videoId, p_redaction: null, p_title: "Bystander", p_purpose: "Protect a bystander", p_spec: spec }));
  await memberRpc(INV)("render_redaction", { p_redaction: rid });
  assert.deepEqual(await work("redact"), ["done"]);
  const r = (await pool.query("select * from public.redactions where id = $1", [rid])).rows[0];
  assert.equal(r.status, "ready");
  const d = (await pool.query("select * from public.derivatives where id = $1", [r.derivative_id])).rows[0];
  const file = join(dir, "redacted.mp4");
  const bytes = await fetchObject(d.storage_key, file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), d.sha256);

  // t = 0.5 s: x = y = 0.225, w = h = 0.225 → centre (216, 162); edges just inside are black too.
  assert.ok(isBlack(await pixel(file, 216, 162, 0.5)), "box centre at 0.5 s");
  assert.ok(isBlack(await pixel(file, Math.floor(0.225 * 640) + 1, Math.floor(0.225 * 480) + 1, 0.5)), "box corner at 0.5 s");
  assert.ok(!isBlack(await pixel(file, 600, 40, 0.5)), "outside the box is untouched");
  // t = 2.5 s: the last keyframe holds until end = 3 s; centre (480, 360). After 3 s the box is gone.
  assert.ok(isBlack(await pixel(file, 480, 360, 2.5)), "box held after the last keyframe");
  assert.ok(!isBlack(await pixel(file, 480, 360, 3.5)), "box ends at its end time");

  const loud = await audioStats(file, 0.2, 0.8), muted = await audioStats(file, 1.05, 1.95), after = await audioStats(file, 2.2, 2.8);
  assert.ok(loud.peak > 0.08 && after.peak > 0.08, `audio kept outside the range (${loud.peak}, ${after.peak})`);
  assert.ok(muted.peak < 0.002, `muted range is silent (peak ${muted.peak})`);

  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format_tags", "-of", "json", file]);
  assert.doesNotMatch(stdout, /Unit 4410/, "the original's metadata is not carried over");

  const after2 = await evidenceRow(videoId);
  assert.equal(after2.verified_sha256, before.verified_sha256);
  const ev = (await custody(videoId)).find((e) => e.action === "REDACTION_CREATED");
  assert.equal(ev.note, `Redacted copy ${d.id} rendered from redaction ${rid} (spec sha256 ${r.spec_sha256}): sha256 ${d.sha256}, ${d.size_bytes} bytes, video/mp4. The original is unchanged.`);
});

test("audio tone ranges replace speech with a 1 kHz tone", async () => {
  const rid = String(await memberRpc(INV)("save_redaction", { p_evidence: audioId, p_redaction: null, p_title: "Name", p_purpose: "Remove a victim's name", p_spec: { version: 1, audio: [{ start: 0.5, end: 1.5, mode: "tone" }] } }));
  await memberRpc(INV)("render_redaction", { p_redaction: rid });
  assert.deepEqual(await work("redact"), ["done"]);
  const d = (await pool.query("select d.* from public.derivatives d join public.redactions r on r.derivative_id = d.id where r.id = $1", [rid])).rows[0];
  assert.equal(d.mime_type, "audio/mp4");
  const file = join(dir, "redacted.m4a");
  await fetchObject(d.storage_key, file);
  const tone = await audioStats(file, 0.6, 1.4), kept = await audioStats(file, 1.8, 2.6);
  assert.ok(Math.abs(tone.perSecond - 1000) < 60, `tone is about 1 kHz (${tone.perSecond})`);
  assert.ok(tone.peak > 0.08 && tone.peak < 0.2, `tone level (${tone.peak})`);
  assert.ok(Math.abs(kept.perSecond - 440) < 40, `original kept outside the range (${kept.perSecond})`);
});

test("photo and PDF redactions burn in black boxes; a redacted PDF keeps no text or metadata", async () => {
  const photo = String(await memberRpc(INV)("save_redaction", { p_evidence: photoId, p_redaction: null, p_title: "Plate", p_purpose: "Licence plate of a bystander",
    p_spec: { version: 1, boxes: [{ id: "p", label: "plate", source: "manual", keyframes: [{ x: 0.5, y: 0.5, w: 0.25, h: 0.25 }] }] } }));
  const doc = String(await memberRpc(INV)("save_redaction", { p_evidence: pdfId, p_redaction: null, p_title: "Address", p_purpose: "Witness home address",
    p_spec: { version: 1, boxes: [{ id: "a", label: "document", source: "manual", page: 1, keyframes: [{ x: 0.1, y: 0.2, w: 0.7, h: 0.06 }] }] } }));
  await memberRpc(INV)("render_redaction", { p_redaction: photo });
  await memberRpc(INV)("render_redaction", { p_redaction: doc });
  assert.deepEqual(await work("redact"), ["done", "done"]);
  const copy = async (rid: string) => (await pool.query("select d.* from public.derivatives d join public.redactions r on r.derivative_id = d.id where r.id = $1", [rid])).rows[0];

  const p = await copy(photo);
  assert.equal(p.mime_type, "image/jpeg");
  await fetchObject(p.storage_key, join(dir, "photo.jpg"));
  assert.ok(isBlack(await pixel(join(dir, "photo.jpg"), 200, 150)));
  assert.ok(!isBlack(await pixel(join(dir, "photo.jpg"), 40, 40)));

  const d = await copy(doc);
  assert.equal(d.mime_type, "application/pdf");
  const pdfFile = join(dir, "redacted.pdf");
  await fetchObject(d.storage_key, pdfFile);
  const text = (await run("pdftotext", [pdfFile, "-"])).stdout;
  assert.equal(text.replace(/\s|\f/g, ""), "", "no text layer survives, on any page");
  const info = (await run("pdfinfo", [pdfFile])).stdout;
  assert.match(info, /^Pages:\s+2$/m);
  assert.doesNotMatch(info, /Det\. Example/, "the original's author is not carried over");
  // The address line sits at y = 600 pt of 792 (from the bottom): about 24% from the top of the page.
  await run("pdftoppm", ["-r", "50", "-png", "-f", "1", "-l", "1", "-singlefile", pdfFile, join(dir, "p1")]);
  assert.ok(isBlack(await pixel(join(dir, "p1.png"), Math.round(612 * 50 / 72 * 0.3), Math.round(792 * 50 / 72 * 0.235))), "the address is under black");
});

test("a redacted copy is disclosed instead of the original and verifies against the signed manifest", async () => {
  const rid = (await pool.query("select id from public.redactions where evidence_id = $1 and status = 'ready'", [videoId])).rows[0].id;
  const pkg = (await memberRpc(INV)("create_disclosure_package", {
    p_case: CASE, p_title: "Defence disclosure", p_recipient_name: "A. Lawyer", p_recipient_org: "Defence", p_recipient_email: null,
    p_purpose: "R. v. Example, disclosure", p_expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), p_evidence: [videoId, pdfId], p_redactions: [rid],
  }) as { token: string }[])[0];
  const recipient: RecipientDeps = { service: service(), storage, signer, ip: "203.0.113.9", userAgent: "e2e" };
  const link = await disclosureFile(recipient, { token: pkg.token, evidenceId: videoId, action: "DOWNLOAD" });
  const got = Buffer.from(await (await fetch(link.url)).arrayBuffer());
  const gotSha = createHash("sha256").update(got).digest("hex");
  assert.equal(gotSha, link.sha256);
  assert.notEqual(gotSha, (await evidenceRow(videoId)).verified_sha256, "the recipient got the redacted copy, not the original");
  const manifest = await disclosureManifest(recipient, { token: pkg.token });
  const report = await verifyManifest(manifest, { [videoId]: gotSha, [pdfId]: (await evidenceRow(pdfId)).verified_sha256 });
  assert.ok(report.ok, JSON.stringify(report.items.map((i) => i.problems)));
  assert.equal(report.items.find((i) => i.evidence_id === videoId)?.disclosed, "redacted");
  const original = await verifyManifest(manifest, { [videoId]: (await evidenceRow(videoId)).verified_sha256 });
  assert.equal(original.ok, false, "the original's bytes do not pass as the disclosed file");
});

test("disposal deletes every derived file from storage and the item's text, then the original", async () => {
  const keys = (await derivatives(videoId)).map((d) => d.storage_key);
  assert.equal(keys.length, 3);
  const policy = (await pool.query(`insert into public.retention_policies (org_id, name, offence_category, retention_days, created_by) values ($1, '1 year', 'Summary', 365, $2) returning id`, [ORG, ADMIN])).rows[0].id;
  await member(ADMIN).rpc("set_case_retention", { p_case: CASE, p_policy: policy });
  await pool.query("update public.cases set status = 'closed' where id = $1", [CASE]);
  const c = await pool.connect();
  try { await c.query("begin"); await c.query("set local session_replication_role = replica"); await c.query("update public.cases set closed_at = now() - interval '400 days' where id = $1", [CASE]); await c.query("commit"); }
  finally { c.release(); }
  for (const id of [videoId, audioId]) {
    const req = String(await member(ADMIN).rpc("request_disposition", { p_evidence: id, p_reason: "Schedule period ended" }));
    await member(ADMIN2).rpc("decide_disposition", { p_request: req, p_approve: true, p_note: null });
    await member(AUDITOR).rpc("decide_disposition", { p_request: req, p_approve: true, p_note: null });
    const out = await carryOutDisposal(member(ADMIN), { requestId: req });
    assert.equal(out.status, "disposed");
  }
  for (const key of keys) await assert.rejects(s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key })), `derived file ${key} is gone`);
  assert.ok((await derivatives(videoId)).every((d) => d.disposed_at));
  assert.equal((await pool.query("select count(*)::int n from public.transcript_segments where evidence_id = $1", [audioId])).rows[0].n, 0);
  const hits = await memberRpc(VIEWER)("search_evidence", { p_query: "camion", p_case: CASE, p_limit: 10 }) as unknown[];
  assert.equal(hits.length, 0, "a disposed transcript is no longer searchable");
  assert.equal((await custody(videoId)).at(-1).action, "DISPOSED");
});

test("the media worker role can do nothing but its own work", async () => {
  const direct = new pg.Client({ connectionString: DB_URL.replace("postgresql://postgres@", "postgresql://e2e_media@") });
  await direct.connect();
  try {
    await assert.rejects(direct.query("select * from public.evidence_items"), /permission denied/);
    await assert.rejects(direct.query("select * from private.media_jobs"), /permission denied/);
    await assert.rejects(direct.query("select * from worker.disclosure_open('x', null, null)"), /permission denied/);
    await assert.rejects(direct.query("select * from worker.claim_integrity_job()"), /permission denied/);
  } finally { await direct.end(); }
  assert.ok(!logs.some((l) => l.event === "media_error"), JSON.stringify(logs.filter((l) => l.event === "media_error")));
});
