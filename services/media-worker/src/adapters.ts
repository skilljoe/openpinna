// Real implementations of the media worker's database, storage and process execution, used by the
// worker (main.ts) and the end-to-end tests.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type pg from "pg";
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand, GetObjectCommand,
  PutObjectCommand, S3Client, UploadPartCommand, type S3ClientConfig,
} from "@aws-sdk/client-s3";
import type { Exec, MediaDb, MediaJob, MediaStore } from "./core.ts";

// Runs a program without a shell. Rejects with the end of its error output when it exits non-zero,
// is killed, or runs past its time limit.
export const spawnExec: Exec = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  const out: Buffer[] = [];
  let outBytes = 0;
  let err = "";
  let killedFor: string | null = null;
  const max = opts.maxBuffer ?? 64 * 1024 ** 2;
  const timer = opts.timeoutMs ? setTimeout(() => { killedFor = `ran longer than ${Math.round(opts.timeoutMs! / 1000)} s`; child.kill("SIGKILL"); }, opts.timeoutMs) : null;
  child.stdout.on("data", (b: Buffer) => {
    outBytes += b.byteLength;
    if (outBytes > max) { killedFor = `wrote more than ${max} bytes`; child.kill("SIGKILL"); return; }
    out.push(b);
  });
  child.stderr.on("data", (b: Buffer) => { err = (err + b.toString("utf8")).slice(-4000); });
  child.on("error", (e) => { if (timer) clearTimeout(timer); reject(new Error(`${cmd} could not be started: ${e.message}`)); });
  child.on("close", (code, signal) => {
    if (timer) clearTimeout(timer);
    if (killedFor) return reject(new Error(`${cmd} was stopped: it ${killedFor}`));
    if (code !== 0) return reject(new Error(`${cmd} failed (${signal ?? `exit ${code}`}): ${err.trim().split("\n").slice(-6).join(" | ")}`));
    resolve({ stdout: Buffer.concat(out), stderr: err });
  });
});

const PART = 64 * 1024 * 1024;

// The storage client, built from this package's own copy of the AWS SDK.
export const makeS3 = (config: S3ClientConfig) => new S3Client(config);

export function s3MediaStore(client: S3Client, opts: { kmsKeyId?: string | null } = {}): MediaStore {
  const sse = opts.kmsKeyId ? { ServerSideEncryption: "aws:kms" as const, SSEKMSKeyId: opts.kmsKeyId } : {};
  return {
    async download(Bucket, Key, version, dest) {
      const byVersion = version && !version.startsWith("etag:") ? { VersionId: version } : {};
      const byEtag = version?.startsWith("etag:") ? { IfMatch: `"${version.slice(5)}"` } : {};
      const res = await client.send(new GetObjectCommand({ Bucket, Key, ...byVersion, ...byEtag }));
      if (!res.Body) throw new Error("Storage returned no body");
      const hash = createHash("sha256");
      let size = 0;
      const tap = new Transform({ transform(chunk: Buffer, _enc, cb) { hash.update(chunk); size += chunk.byteLength; cb(null, chunk); } });
      await pipeline(res.Body as Readable, tap, createWriteStream(dest));
      return { sha256: hash.digest("hex"), size };
    },
    async upload(Bucket, Key, file, ContentType) {
      const size = (await stat(file)).size;
      if (size <= PART) {
        await client.send(new PutObjectCommand({ Bucket, Key, ContentType, ContentLength: size, Body: createReadStream(file), ...sse }));
        return;
      }
      const { UploadId } = await client.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType, ...sse }));
      if (!UploadId) throw new Error("Storage did not return an upload id");
      try {
        const parts: { PartNumber: number; ETag: string }[] = [];
        for (let n = 1, start = 0; start < size; n++, start += PART) {
          const end = Math.min(size, start + PART);
          const out = await client.send(new UploadPartCommand({
            Bucket, Key, UploadId, PartNumber: n, ContentLength: end - start, Body: createReadStream(file, { start, end: end - 1 }),
          }));
          parts.push({ PartNumber: n, ETag: out.ETag! });
        }
        await client.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: parts } }));
      } catch (error) {
        await client.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId })).catch(() => undefined);
        throw error;
      }
    },
    async remove(Bucket, Key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key }));
    },
  };
}

// Database access for a login role granted media_worker: it can claim media jobs and record their
// results, nothing else.
export function pgMediaDb(pool: pg.Pool): MediaDb {
  const one = async <T>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows[0] as T;
  const j = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));
  return {
    async claim(kinds) {
      const row = await one<MediaJob | undefined>("select * from worker.claim_media_job($1)", [kinds]);
      return row ?? null;
    },
    async recordInfo(job, info, waveform) {
      await pool.query("select worker.record_media_info($1, $2, $3, $4)", [job.job_id, job.claim, j(info), j(waveform)]);
    },
    async recordDerivative(job, kind, key, sha, size, mime, source, details) {
      return (await one<{ id: string }>("select worker.record_derivative($1, $2, $3, $4, $5, $6, $7, $8, $9) as id",
        [job.job_id, job.claim, kind, key, sha, size, mime, source, j(details)])).id;
    },
    async recordDocumentText(job, pages, source) {
      return (await one<{ n: number }>("select worker.record_document_text($1, $2, $3, $4) as n", [job.job_id, job.claim, j(pages), source])).n;
    },
    async recordTranscript(job, language, engine, model, modelSha, segments, source) {
      return (await one<{ id: string }>("select worker.record_transcript($1, $2, $3, $4, $5, $6, $7, $8) as id",
        [job.job_id, job.claim, language, engine, model, modelSha, j(segments), source])).id;
    },
    async startRedaction(job) {
      await pool.query("select worker.start_redaction($1, $2)", [job.job_id, job.claim]);
    },
    async recordRedaction(job, key, sha, size, mime, source, specSha) {
      return (await one<{ id: string }>("select worker.record_redaction($1, $2, $3, $4, $5, $6, $7, $8) as id",
        [job.job_id, job.claim, key, sha, size, mime, source, specSha])).id;
    },
    async finish(job) {
      await pool.query("select worker.finish_media_job($1, $2)", [job.job_id, job.claim]);
    },
    async fail(job, error, permanent) {
      return (await one<{ o: string }>("select worker.fail_media_job($1, $2, $3, $4) as o", [job.job_id, job.claim, error, permanent])).o;
    },
  };
}

// SHA-256 of a model file, recorded with every machine transcript.
export async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
