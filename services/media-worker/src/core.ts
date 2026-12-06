// Media worker core: claims a media job, reads the exact verified version of the original, checks its
// SHA-256, does the work with ffmpeg, poppler, tesseract or whisper.cpp, uploads any new file under
// derived/<org>/<evidence>/, and records the result through the worker.* database functions.
// The original is only ever read. Database, storage and process execution are passed in, so tests can
// run the real tools against fakes or a real database (tests/e2e/media-flow.test.ts).

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  BROWSER_IMAGE_TYPES, imageProxyArgs, parseProbe, peaks, pictureRedactionArgs, probeArgs, proxyArgs, redactionPlan, thumbnailArgs,
  transcriptionAudioArgs, waveformArgs, type ProbeInfo,
} from "../../../shared/media/ffmpeg.js";
import { specProblem, specSha256, type MediaKind, type RedactionSpec } from "../../../shared/media/spec.js";
import { parseWhisperJson, whisperArgs, type Segment } from "../../../shared/media/whisper.js";

export type MediaJob = {
  job_id: string;
  claim: string;
  kind: "proxy" | "extract_text" | "transcribe" | "redact";
  params: Record<string, unknown>;
  attempts: number;
  evidence_id: string;
  org_id: string;
  evidence_kind: MediaKind;
  mime_type: string | null;
  original_filename: string | null;
  size_bytes: number | string | null;
  storage_bucket: string;
  storage_key: string;
  storage_version_id: string | null;
  verified_sha256: string;
  redaction_id: string | null;
  redaction_spec: RedactionSpec | null;
};

export type InfoRecord = Omit<ProbeInfo, "audio_streams" | "has_video" | "rotation"> & { page_count?: number | null };
export type PageText = { page: number; method: "text-layer" | "ocr" | "plain-text"; text: string };

export interface MediaDb {
  claim(kinds: string[] | null): Promise<MediaJob | null>;
  recordInfo(job: MediaJob, info: Partial<InfoRecord>, waveform: number[] | null): Promise<void>;
  recordDerivative(job: MediaJob, kind: "proxy" | "thumbnail", key: string, sha256: string, size: number, mime: string, sourceSha256: string, details: Record<string, unknown> | null): Promise<string>;
  recordDocumentText(job: MediaJob, pages: PageText[], sourceSha256: string): Promise<number>;
  recordTranscript(job: MediaJob, language: "en" | "fr", engine: string, model: string, modelSha256: string, segments: Segment[], sourceSha256: string): Promise<string>;
  startRedaction(job: MediaJob): Promise<void>;
  recordRedaction(job: MediaJob, key: string, sha256: string, size: number, mime: string, sourceSha256: string, specSha256: string): Promise<string>;
  finish(job: MediaJob): Promise<void>;
  fail(job: MediaJob, error: string, permanent: boolean): Promise<string>;
}

export interface MediaStore {
  // Streams the object (the given version, or the version matching "etag:<etag>") to dest and returns
  // the SHA-256 and size of the bytes written.
  download(bucket: string, key: string, version: string | null, dest: string): Promise<{ sha256: string; size: number }>;
  upload(bucket: string, key: string, file: string, mime: string): Promise<void>;
  remove(bucket: string, key: string): Promise<void>;
}

export type ExecResult = { stdout: Buffer; stderr: string };
export type Exec = (cmd: string, args: string[], opts?: { timeoutMs?: number; maxBuffer?: number }) => Promise<ExecResult>;

export type WhisperConfig = { bin: string; model: string; modelName: string; modelSha256: string; engine: string; threads: number };
export type Tools = {
  exec: Exec;
  ffmpeg?: string;
  ffprobe?: string;
  whisper?: WhisperConfig | null;
  tesseract?: string | null;
  tmpRoot?: string;
};

export type Log = (event: string, fields: Record<string, unknown>) => void;

// An input that can never succeed (an unreadable file type, a language other than English or French,
// a file that no longer matches its verified hash). The job fails at once instead of being retried.
export class PermanentError extends Error {
  constructor(message: string) { super(message); this.name = "PermanentError"; }
}

export async function sha256File(path: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) { hash.update(chunk as Buffer); size += (chunk as Buffer).byteLength; }
  return { sha256: hash.digest("hex"), size };
}

export const derivedKey = (job: Pick<MediaJob, "org_id" | "evidence_id">, ext: string) => `derived/${job.org_id}/${job.evidence_id}/${randomUUID()}.${ext}`;

type Ctx = { job: MediaJob; db: MediaDb; store: MediaStore; tools: Required<Pick<Tools, "exec" | "ffmpeg" | "ffprobe">> & Tools; dir: string; original: string; log: Log };

// Uploads a new file and records it. If recording fails, the uploaded object is removed again, so
// storage never holds a derived file the database does not know about.
async function publish<T>(ctx: Ctx, file: string, ext: string, mime: string, record: (key: string, sha256: string, size: number) => Promise<T>): Promise<T> {
  const { sha256, size } = await sha256File(file);
  if (!size) throw new Error("The tool produced an empty file");
  const key = derivedKey(ctx.job, ext);
  await ctx.store.upload(ctx.job.storage_bucket, key, file, mime);
  try {
    return await record(key, sha256, size);
  } catch (error) {
    await ctx.store.remove(ctx.job.storage_bucket, key).catch((e) => ctx.log("cleanup_failed", { key, error: String(e) }));
    throw error;
  }
}

async function probe(ctx: Ctx): Promise<ProbeInfo> {
  try {
    const { stdout } = await ctx.tools.exec(ctx.tools.ffprobe, probeArgs(ctx.original), { timeoutMs: 120_000 });
    return parseProbe(stdout.toString("utf8"));
  } catch (error) {
    throw new PermanentError(`The file could not be read as media: ${message(error)}`);
  }
}

const infoRecord = (i: ProbeInfo): Partial<InfoRecord> => ({
  container: i.container, duration_seconds: i.duration_seconds, width: i.width, height: i.height, frame_rate: i.frame_rate,
  video_codec: i.video_codec, audio_codec: i.audio_codec, audio_channels: i.audio_channels, sample_rate: i.sample_rate, details: i.details,
});

async function doProxy(ctx: Ctx) {
  const { job, tools, dir, original } = ctx;
  const info = await probe(ctx);
  let waveform: number[] | null = null;
  if (info.audio_streams && job.evidence_kind !== "image") {
    const pcm = join(dir, "waveform.pcm");
    await tools.exec(tools.ffmpeg, waveformArgs(original, pcm), { timeoutMs: 60 * 60_000 });
    waveform = await peaks(createReadStream(pcm), (await stat(pcm)).size);
    await rm(pcm, { force: true });
  }
  await ctx.db.recordInfo(job, infoRecord(info), waveform);
  const sourceSha = job.verified_sha256;

  if (job.evidence_kind === "image") {
    if (!info.has_video) throw new PermanentError("The picture could not be decoded");
    if (!BROWSER_IMAGE_TYPES.includes((job.mime_type ?? "").toLowerCase())) {
      const out = join(dir, "proxy.jpg");
      await tools.exec(tools.ffmpeg, imageProxyArgs(original, out), { timeoutMs: 10 * 60_000 });
      await publish(ctx, out, "jpg", "image/jpeg", (key, sha, size) =>
        ctx.db.recordDerivative(job, "proxy", key, sha, size, "image/jpeg", sourceSha, { width: info.width, height: info.height }));
    }
  } else if (info.has_video || info.audio_streams) {
    const out = join(dir, info.has_video ? "proxy.mp4" : "proxy.m4a");
    const plan = proxyArgs(original, out, info);
    await tools.exec(tools.ffmpeg, plan.args, { timeoutMs: 6 * 3600_000 });
    await publish(ctx, out, plan.ext, plan.mime, (key, sha, size) =>
      ctx.db.recordDerivative(job, "proxy", key, sha, size, plan.mime, sourceSha, { duration_seconds: info.duration_seconds }));
  } else {
    throw new PermanentError("The file has neither a picture nor sound that can be decoded");
  }
  if (info.has_video) {
    const thumb = join(dir, "thumb.jpg");
    await tools.exec(tools.ffmpeg, thumbnailArgs(original, thumb, info), { timeoutMs: 5 * 60_000 });
    await publish(ctx, thumb, "jpg", "image/jpeg", (key, sha, size) =>
      ctx.db.recordDerivative(job, "thumbnail", key, sha, size, "image/jpeg", sourceSha, null));
  }
}

export async function pdfPageCount(exec: Exec, file: string): Promise<number> {
  let out: ExecResult;
  try {
    out = await exec("pdfinfo", [file], { timeoutMs: 120_000 });
  } catch (error) {
    throw new PermanentError(`The PDF could not be opened: ${message(error)}`);
  }
  const m = /^Pages:\s+(\d+)/m.exec(out.stdout.toString("utf8"));
  if (!m) throw new PermanentError("The PDF's page count could not be read");
  const n = Number(m[1]);
  if (n < 1 || n > 10000) throw new PermanentError(`The PDF has ${n} pages; between 1 and 10000 are supported`);
  return n;
}

// A page with fewer than this many letters or digits in its text layer is treated as a scan.
const MIN_TEXT_CHARS = 20;
const MAX_PAGE_CHARS = 200_000;

async function doExtractText(ctx: Ctx) {
  const { job, tools, dir, original } = ctx;
  const mime = (job.mime_type ?? "").toLowerCase();
  const pages: PageText[] = [];
  if (mime === "text/plain") {
    const text = new TextDecoder("utf-8").decode(await readFile(original)).replace(/\u0000/g, "");
    for (let i = 0; i < Math.max(1, Math.ceil(text.length / MAX_PAGE_CHARS)) && i < 10000; i++) {
      pages.push({ page: i + 1, method: "plain-text", text: text.slice(i * MAX_PAGE_CHARS, (i + 1) * MAX_PAGE_CHARS) });
    }
    await ctx.db.recordInfo(job, { page_count: pages.length }, null);
  } else {
    const count = await pdfPageCount(tools.exec, original);
    await ctx.db.recordInfo(job, { page_count: count }, null);
    const { stdout } = await tools.exec("pdftotext", ["-enc", "UTF-8", "-layout", original, "-"], { timeoutMs: 30 * 60_000, maxBuffer: 512 * 1024 ** 2 });
    const layer = stdout.toString("utf8").split("\f");
    for (let p = 1; p <= count; p++) {
      let text = (layer[p - 1] ?? "").replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").trim();
      let method: PageText["method"] = "text-layer";
      if ((text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < MIN_TEXT_CHARS && tools.tesseract) {
        const img = join(dir, `ocr-${p}`);
        await tools.exec("pdftoppm", ["-r", "300", "-gray", "-png", "-f", String(p), "-l", String(p), "-singlefile", original, img], { timeoutMs: 10 * 60_000 });
        const ocr = await tools.exec(tools.tesseract, [`${img}.png`, "stdout", "-l", "eng+fra"], { timeoutMs: 10 * 60_000, maxBuffer: 64 * 1024 ** 2 });
        await rm(`${img}.png`, { force: true });
        const read = ocr.stdout.toString("utf8").trim();
        if (read) { text = read; method = "ocr"; }
      }
      pages.push({ page: p, method, text: text.slice(0, MAX_PAGE_CHARS) });
    }
  }
  await ctx.db.recordDocumentText(job, pages, job.verified_sha256);
}

async function doTranscribe(ctx: Ctx) {
  const { job, tools, dir, original } = ctx;
  const w = tools.whisper;
  if (!w) throw new Error("Transcription is not configured on this worker (WHISPER_MODEL is not set)");
  const language = String(job.params.language ?? "auto") as "en" | "fr" | "auto";
  if (!["en", "fr", "auto"].includes(language)) throw new PermanentError(`Unsupported language: ${language}`);
  const info = await probe(ctx);
  if (!info.audio_streams) throw new PermanentError("The file has no audio to transcribe");
  await ctx.db.recordInfo(job, infoRecord(info), null);
  const wav = join(dir, "audio.wav");
  await tools.exec(tools.ffmpeg, transcriptionAudioArgs(original, wav), { timeoutMs: 3 * 3600_000 });
  const base = join(dir, "transcript");
  await tools.exec(w.bin, whisperArgs(w.model, wav, base, language, w.threads), { timeoutMs: 12 * 3600_000, maxBuffer: 64 * 1024 ** 2 });
  const result = parseWhisperJson(await readFile(`${base}.json`, "utf8"));
  const detected = (language === "auto" ? result.language : language) ?? "";
  if (detected !== "en" && detected !== "fr") {
    throw new PermanentError(`The speech was detected as "${detected || "unknown"}"; only English and French transcripts are supported`);
  }
  await ctx.db.recordTranscript(job, detected, w.engine, w.modelName, w.modelSha256, result.segments, job.verified_sha256);
}

const PDF_DPI = 200;

async function doRedact(ctx: Ctx) {
  const { job, tools, dir, original } = ctx;
  const spec = job.redaction_spec;
  const problem = specProblem(spec, job.evidence_kind, job.mime_type);
  if (!spec || problem) throw new PermanentError(`The redaction cannot be rendered: ${problem ?? "no specification"}`);
  await ctx.db.startRedaction(job);
  const specHash = await specSha256(spec);
  const record = (mime: string) => (key: string, sha: string, size: number) =>
    ctx.db.recordRedaction(job, key, sha, size, mime, job.verified_sha256, specHash);

  if (job.evidence_kind === "video" || job.evidence_kind === "audio") {
    const info = await probe(ctx);
    const out = join(dir, info.has_video ? "redacted.mp4" : "redacted.m4a");
    const graphFile = join(dir, "graph.txt");
    const plan = redactionPlan(spec, info, original, graphFile, out);
    await writeFile(graphFile, plan.graph);
    await tools.exec(tools.ffmpeg, plan.args, { timeoutMs: 12 * 3600_000 });
    await publish(ctx, out, plan.ext, plan.mime, record(plan.mime));
  } else if (job.evidence_kind === "image") {
    const jpeg = (job.mime_type ?? "").toLowerCase() === "image/jpeg";
    const out = join(dir, jpeg ? "redacted.jpg" : "redacted.png");
    await tools.exec(tools.ffmpeg, pictureRedactionArgs(spec.boxes ?? [], original, out, jpeg), { timeoutMs: 10 * 60_000 });
    await publish(ctx, out, jpeg ? "jpg" : "png", jpeg ? "image/jpeg" : "image/png", record(jpeg ? "image/jpeg" : "image/png"));
  } else {
    // Every page is turned into a picture, boxed and put into a new PDF. Nothing of the original's text
    // layer, metadata, attachments, forms or scripts can survive, on boxed pages or any other.
    const count = await pdfPageCount(tools.exec, original);
    const boxes = spec.boxes ?? [];
    if (boxes.some((b) => (b.page ?? 0) > count)) throw new PermanentError(`A box is on a page after the last page (${count})`);
    const pdf = await PDFDocument.create();
    pdf.setProducer("OpenPinna redaction");
    pdf.setCreator("OpenPinna");
    for (let p = 1; p <= count; p++) {
      const page = join(dir, `page-${p}`);
      await tools.exec("pdftoppm", ["-r", String(PDF_DPI), "-png", "-f", String(p), "-l", String(p), "-singlefile", original, page], { timeoutMs: 10 * 60_000 });
      const pageBoxes = boxes.filter((b) => b.page === p);
      let png = `${page}.png`;
      if (pageBoxes.length) {
        const boxed = `${page}-boxed.png`;
        await tools.exec(tools.ffmpeg, pictureRedactionArgs(pageBoxes, png, boxed, false), { timeoutMs: 10 * 60_000 });
        await rm(png, { force: true });
        png = boxed;
      }
      const image = await pdf.embedPng(await readFile(png));
      const w = (image.width * 72) / PDF_DPI, h = (image.height * 72) / PDF_DPI;
      pdf.addPage([w, h]).drawImage(image, { x: 0, y: 0, width: w, height: h });
      await rm(png, { force: true });
    }
    const out = join(dir, "redacted.pdf");
    await writeFile(out, await pdf.save({ useObjectStreams: true }));
    await publish(ctx, out, "pdf", "application/pdf", record("application/pdf"));
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 1500);

// Processes one claimed job and records its outcome. Never throws for a job's own failure.
export async function processMediaJob(job: MediaJob, db: MediaDb, store: MediaStore, tools: Tools, log: Log): Promise<"done" | string> {
  const started = Date.now();
  const dir = await mkdtemp(join(tools.tmpRoot ?? tmpdir(), "openpinna-media-"));
  const full = { ffmpeg: "ffmpeg", ffprobe: "ffprobe", ...tools };
  try {
    const original = join(dir, "original");
    await mkdir(dir, { recursive: true });
    const read = await store.download(job.storage_bucket, job.storage_key, job.storage_version_id, original);
    if (read.sha256 !== job.verified_sha256) {
      log("integrity_alert", { evidence: job.evidence_id, expected: job.verified_sha256, read: read.sha256 });
      throw new PermanentError(`The stored file no longer matches its verified SHA-256 (expected ${job.verified_sha256}, read ${read.sha256}). Nothing was processed.`);
    }
    const ctx: Ctx = { job, db, store, tools: full, dir, original, log };
    if (job.kind === "proxy") await doProxy(ctx);
    else if (job.kind === "extract_text") await doExtractText(ctx);
    else if (job.kind === "transcribe") await doTranscribe(ctx);
    else if (job.kind === "redact") await doRedact(ctx);
    else throw new PermanentError(`Unknown job kind ${job.kind}`);
    await db.finish(job);
    log("media_done", { job: job.job_id, kind: job.kind, evidence: job.evidence_id, ms: Date.now() - started });
    return "done";
  } catch (error) {
    const permanent = error instanceof PermanentError;
    const text = `${error instanceof Error ? error.name : "Error"}: ${message(error)}`;
    const outcome = await db.fail(job, text, permanent).catch((e) => { log("record_failed", { job: job.job_id, error: String(e) }); return "unrecorded"; });
    log("media_error", { job: job.job_id, kind: job.kind, evidence: job.evidence_id, attempt: job.attempts, outcome, permanent, error: text });
    return outcome;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function runMediaWorker(db: MediaDb, store: MediaStore, tools: Tools, opts: { kinds: string[] | null; log: Log; signal: AbortSignal; pollMs: number; wake: () => Promise<void> }) {
  while (!opts.signal.aborted) {
    let job: MediaJob | null = null;
    try {
      job = await db.claim(opts.kinds);
      if (job) await processMediaJob(job, db, store, tools, opts.log);
    } catch (error) {
      opts.log("worker_error", { error: message(error) });
      await sleep(Math.min(opts.pollMs, 5000), opts.signal);
    }
    if (!job && !opts.signal.aborted) await Promise.race([opts.wake(), sleep(opts.pollMs, opts.signal)]);
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}
