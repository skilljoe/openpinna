// Media worker entry point. Configuration comes only from the environment:
//   DATABASE_URL         Postgres connection for a login role granted media_worker
//                        (it can claim media jobs and record results, nothing else)
//   EVIDENCE_S3_BUCKET, EVIDENCE_S3_REGION, EVIDENCE_S3_ACCESS_KEY_ID, EVIDENCE_S3_SECRET_ACCESS_KEY
//   EVIDENCE_S3_ENDPOINT, EVIDENCE_S3_FORCE_PATH_STYLE   (Supabase Storage or MinIO; unset for AWS)
//   EVIDENCE_KMS_KEY_ID  optional; derived files are encrypted with it like originals
//   WHISPER_MODEL        path of the whisper.cpp model file; unset = this worker does not transcribe
//   WHISPER_MODEL_NAME   name recorded with each transcript (default: the file name)
//   WHISPER_MODEL_SHA256 optional; the worker refuses to start if the model file differs
//   WHISPER_BIN (default whisper-cli), WHISPER_VERSION (recorded as "whisper.cpp <version>"), WHISPER_THREADS
//   TESSERACT            OCR program for scanned PDF pages (default tesseract; "off" to disable)
//   MEDIA_WORKER_KINDS   optional comma list (proxy,extract_text,transcribe,redact) to split work across machines
//   WORKER_CONCURRENCY (default 1), WORKER_POLL_MS (default 30000), MEDIA_TMP (default the system temp folder)
// Storage access needed: s3:GetObject and s3:GetObjectVersion on the bucket, s3:PutObject on derived/*,
// and s3:DeleteObject on derived/* (only to remove a file whose recording failed).

import pg from "pg";
import { S3Client } from "@aws-sdk/client-s3";
import { basename } from "node:path";
import { availableParallelism } from "node:os";
import { runMediaWorker, type Tools } from "./core.ts";
import { fileSha256, pgMediaDb, s3MediaStore, spawnExec } from "./adapters.ts";

const env = process.env;
const log = (event: string, fields: Record<string, unknown>) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
const required = ["DATABASE_URL", "EVIDENCE_S3_BUCKET", "EVIDENCE_S3_REGION", "EVIDENCE_S3_ACCESS_KEY_ID", "EVIDENCE_S3_SECRET_ACCESS_KEY"];
const missing = required.filter((k) => !env[k]);
if (missing.length) {
  log("config_error", { missing });
  process.exit(2);
}

const kinds = env.MEDIA_WORKER_KINDS ? env.MEDIA_WORKER_KINDS.split(",").map((k) => k.trim()).filter(Boolean) : null;
let whisper: Tools["whisper"] = null;
if (env.WHISPER_MODEL) {
  const sha = await fileSha256(env.WHISPER_MODEL);
  if (env.WHISPER_MODEL_SHA256 && env.WHISPER_MODEL_SHA256.toLowerCase() !== sha) {
    log("config_error", { problem: "WHISPER_MODEL_SHA256 does not match the model file", expected: env.WHISPER_MODEL_SHA256, actual: sha });
    process.exit(2);
  }
  whisper = {
    bin: env.WHISPER_BIN || "whisper-cli",
    model: env.WHISPER_MODEL,
    modelName: env.WHISPER_MODEL_NAME || basename(env.WHISPER_MODEL),
    modelSha256: sha,
    engine: `whisper.cpp ${env.WHISPER_VERSION || "unknown version"}`,
    threads: Number(env.WHISPER_THREADS || Math.max(1, availableParallelism() - 1)),
  };
} else if (!kinds || kinds.includes("transcribe")) {
  log("config_warning", { problem: "WHISPER_MODEL is not set; transcription jobs will fail until it is" });
}

const tools: Tools = {
  exec: spawnExec,
  whisper,
  tesseract: env.TESSERACT === "off" ? null : env.TESSERACT || "tesseract",
  tmpRoot: env.MEDIA_TMP || undefined,
};

const concurrency = Number(env.WORKER_CONCURRENCY || 1);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: concurrency + 1, application_name: "openpinna-media-worker" });
const s3 = new S3Client({
  region: env.EVIDENCE_S3_REGION,
  endpoint: env.EVIDENCE_S3_ENDPOINT || undefined,
  forcePathStyle: env.EVIDENCE_S3_FORCE_PATH_STYLE === "true",
  credentials: { accessKeyId: env.EVIDENCE_S3_ACCESS_KEY_ID!, secretAccessKey: env.EVIDENCE_S3_SECRET_ACCESS_KEY! },
});
const db = pgMediaDb(pool);
const store = s3MediaStore(s3, { kmsKeyId: env.EVIDENCE_KMS_KEY_ID || null });

// One listening connection wakes idle loops as soon as work is queued.
const waiters = new Set<() => void>();
const listener = new pg.Client({ connectionString: env.DATABASE_URL });
await listener.connect();
listener.on("notification", () => { for (const w of waiters) w(); waiters.clear(); });
await listener.query("listen media_jobs");
const wake = () => new Promise<void>((resolve) => waiters.add(resolve));

const controller = new AbortController();
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { log("shutdown", { signal: sig }); controller.abort(); for (const w of waiters) w(); });

const pollMs = Number(env.WORKER_POLL_MS || 30_000);
log("started", { concurrency, pollMs, kinds: kinds ?? "all", transcription: whisper ? { engine: whisper.engine, model: whisper.modelName, sha256: whisper.modelSha256 } : null, ocr: Boolean(tools.tesseract) });
await Promise.all(Array.from({ length: concurrency }, () => runMediaWorker(db, store, tools, { kinds, log, signal: controller.signal, pollMs, wake })));
await listener.end();
await pool.end();
log("stopped", {});
