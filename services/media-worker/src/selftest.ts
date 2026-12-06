// Self-test of a built media worker image, run by .github/workflows/media-worker.yml:
//   docker run --rm -v "$PWD/speech:/speech:ro" openpinna-media-worker \
//     node --experimental-strip-types --import ./tests/ts-resolve.mjs services/media-worker/src/selftest.ts /speech
// It runs the real job code with the image's own ffmpeg, poppler, tesseract and whisper.cpp model,
// against an in-memory database and a folder standing in for storage, and checks the results:
//   * English and French speech (made with espeak-ng on the CI runner) is transcribed, the language is
//     detected, and the expected words are found;
//   * a scanned PDF page (no text layer) is read by OCR;
//   * a rotated video and an EXIF-rotated photo are boxed in upright coordinates, as a browser shows them.
// Exits non-zero on any failure.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { processMediaJob, sha256File, type MediaDb, type MediaJob, type MediaStore, type PageText, type Tools } from "./core.ts";
import { fileSha256, spawnExec } from "./adapters.ts";
import type { Segment } from "../../../shared/media/whisper.ts";

const speech = process.argv[2] ?? "/speech";
const work = await mkdtemp(join(tmpdir(), "selftest-"));
const storeDir = join(work, "store");
await mkdir(join(storeDir, "org", "o"), { recursive: true });
const ff = (...args: string[]) => spawnExec("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args], { timeoutMs: 120_000 });

let jobError: string | null = null;
const results: { transcripts: { language: string; segments: Segment[]; model: string; sha: string }[]; pages: PageText[]; copies: string[] } = { transcripts: [], pages: [], copies: [] };
const db: MediaDb = {
  async claim() { return null; },
  async recordInfo() {},
  async recordDerivative() { return randomUUID(); },
  async recordDocumentText(_j, pages) { results.pages = pages; return pages.length; },
  async recordTranscript(_j, language, _e, model, sha, segments) { results.transcripts.push({ language, segments, model, sha }); return randomUUID(); },
  async startRedaction() {},
  async recordRedaction(_j, key) { results.copies.push(join(storeDir, key)); return randomUUID(); },
  async finish() {},
  async fail(_j, error) { jobError = error; },
};
const store: MediaStore = {
  async download(_b, key, _v, dest) { await copyFile(join(storeDir, key), dest); return sha256File(dest); },
  async upload(_b, key, file) { await mkdir(join(storeDir, key, ".."), { recursive: true }); await copyFile(file, join(storeDir, key)); },
  async remove() {},
};
const model = process.env.WHISPER_MODEL!;
const tools: Tools = {
  exec: spawnExec,
  tesseract: "tesseract",
  whisper: { bin: "whisper-cli", model, modelName: process.env.WHISPER_MODEL_NAME ?? "model", modelSha256: await fileSha256(model), engine: `whisper.cpp ${process.env.WHISPER_VERSION}`, threads: 4 },
};
async function job(file: string, fields: Partial<MediaJob>): Promise<MediaJob> {
  const key = `org/o/original-${randomUUID()}`;
  await copyFile(file, join(storeDir, key));
  return {
    job_id: randomUUID(), claim: randomUUID(), kind: "proxy", params: {}, attempts: 1, evidence_id: randomUUID(), org_id: randomUUID(),
    evidence_kind: "video", mime_type: null, original_filename: null, size_bytes: null, storage_bucket: "evidence", storage_key: key,
    storage_version_id: null, verified_sha256: (await sha256File(file)).sha256, redaction_id: null, redaction_spec: null, ...fields,
  };
}
async function run(j: MediaJob) {
  jobError = null;
  await processMediaJob(j, db, store, tools, log);
  if (jobError) throw new Error(`job failed: ${jobError}`);
}
const log = (event: string, fields: Record<string, unknown>) => console.log(JSON.stringify({ event, ...fields }));
async function pixel(file: string, x: number, y: number, at?: number) {
  const seek = at === undefined ? [] : ["-ss", String(at)];
  const { stdout } = await spawnExec("ffmpeg", ["-v", "error", ...seek, "-i", file, "-frames:v", "1", "-vf", `format=rgb24,crop=1:1:${x}:${y}`, "-f", "rawvideo", "-"]);
  return Array.from(stdout);
}
const black = (p: number[]) => p.every((v) => v < 24);
let failures = 0;
async function check(name: string, fn: () => Promise<void>) {
  try { await fn(); console.log(`PASS  ${name}`); } catch (e) { failures++; console.log(`FAIL  ${name}: ${e instanceof Error ? e.message : String(e)}`); }
}

await check("English speech is transcribed and detected as English", async () => {
  await run(await job(join(speech, "en.wav"), { kind: "transcribe", evidence_kind: "audio", params: { language: "auto" } }));
  const t = results.transcripts.at(-1)!;
  const text = t.segments.map((s) => s.text).join(" ").toLowerCase();
  console.log(`      heard: ${text}`);
  assert.equal(t.language, "en");
  for (const word of ["truck", "north"]) assert.ok(text.includes(word), `"${word}" not heard`);
  assert.ok(t.segments.every((s) => s.end_ms >= s.start_ms), "segment times");
  assert.ok(t.segments.some((s) => s.words && s.words.length > 2), "word timings present");
  assert.match(t.sha, /^[0-9a-f]{64}$/);
});

await check("French speech is transcribed and detected as French", async () => {
  await run(await job(join(speech, "fr.wav"), { kind: "transcribe", evidence_kind: "audio", params: { language: "auto" } }));
  const t = results.transcripts.at(-1)!;
  const text = t.segments.map((s) => s.text).join(" ").toLowerCase();
  console.log(`      heard: ${text}`);
  assert.equal(t.language, "fr");
  for (const word of ["camion", "nord"]) assert.ok(text.includes(word), `"${word}" not heard`);
});

await check("a scanned PDF page with no text layer is read by OCR", async () => {
  const src = await PDFDocument.create();
  const font = await src.embedFont(StandardFonts.HelveticaBold);
  src.addPage([612, 792]).drawText("SEIZED EXHIBIT 4471", { x: 72, y: 600, size: 36, font });
  await writeFile(join(work, "typed.pdf"), await src.save());
  await spawnExec("pdftoppm", ["-r", "200", "-png", "-singlefile", join(work, "typed.pdf"), join(work, "scan")]);
  const scan = await PDFDocument.create();
  const img = await scan.embedPng(await readFile(join(work, "scan.png")));
  scan.addPage([612, 792]).drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
  await writeFile(join(work, "scan.pdf"), await scan.save());
  const layer = (await spawnExec("pdftotext", [join(work, "scan.pdf"), "-"])).stdout.toString().trim();
  assert.equal(layer, "", "the test page has no text layer");
  await run(await job(join(work, "scan.pdf"), { kind: "extract_text", evidence_kind: "document", mime_type: "application/pdf" }));
  assert.equal(results.pages[0].method, "ocr");
  assert.match(results.pages[0].text, /SEIZED EXHIBIT 4471/);
});

await check("a rotated video is boxed in upright coordinates", async () => {
  await ff("-f", "lavfi", "-i", "color=c=0x3366cc:s=320x240:r=25:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(work, "flat.mp4"));
  await ff("-display_rotation", "90", "-i", join(work, "flat.mp4"), "-c", "copy", join(work, "rotated.mp4"));
  await run(await job(join(work, "rotated.mp4"), { kind: "redact", evidence_kind: "video", mime_type: "video/mp4",
    redaction_spec: { version: 1, boxes: [{ id: "b", label: "face", source: "manual", start: 0, end: 2, keyframes: [{ t: 0, x: 0, y: 0, w: 0.5, h: 0.25 }] }] } }));
  const out = results.copies.at(-1)!;
  const size = (await spawnExec("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", out])).stdout.toString().trim();
  assert.equal(size, "240,320", "upright frame size");
  assert.ok(black(await pixel(out, 60, 40, 0.5)), "top-left quarter-height box is black");
  assert.ok(!black(await pixel(out, 180, 200, 0.5)), "the rest is untouched");
});

await check("an EXIF-rotated photo is boxed in upright coordinates", async () => {
  await ff("-f", "lavfi", "-i", "color=c=0x3366cc:s=320x240:d=1", "-frames:v", "1", join(work, "flat.jpg"));
  const jpg = await readFile(join(work, "flat.jpg"));
  const tiff = Buffer.concat([Buffer.from("II*\0"), Buffer.from([8, 0, 0, 0, 1, 0]), Buffer.from([0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]), Buffer.alloc(4)]);
  const app1 = Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
  const seg = Buffer.concat([Buffer.from([0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255]), app1]);
  await writeFile(join(work, "exif.jpg"), Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)]));
  await run(await job(join(work, "exif.jpg"), { kind: "redact", evidence_kind: "image", mime_type: "image/jpeg",
    redaction_spec: { version: 1, boxes: [{ id: "b", label: "plate", source: "manual", keyframes: [{ x: 0, y: 0, w: 1, h: 0.25 }] }] } }));
  const out = results.copies.at(-1)!;
  const size = (await spawnExec("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", out])).stdout.toString().trim();
  assert.equal(size, "240,320", "upright photo size");
  assert.ok(black(await pixel(out, 120, 40)), "top band is black");
  assert.ok(!black(await pixel(out, 120, 200)), "the rest is untouched");
});

console.log(failures ? `\n${failures} self-test check(s) failed.` : "\nAll self-test checks passed.");
process.exit(failures ? 1 : 0);
