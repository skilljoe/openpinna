// Evidence file API: signs direct-to-storage uploads and downloads for the Evidence System.
//
// Trust model
//   * The database decides. Every request carries the member's own Supabase access token, and
//     every decision (may this person upload to this case, is this upload theirs, may they open
//     this file) is made by a database function under that token, with row-level security and
//     the two-step sign-in check. This file holds no access rules of its own.
//   * Files never pass through this function. It only signs short-lived URLs for one object.
//   * Storage keys come from the database, never from the request.
//   * Storage credentials live only in server environment variables.

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  ListPartsCommand,
  PutObjectLegalHoldCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import pg from "pg";
// Types only: erased at build time, so this file has no runtime import outside api/. The route
// (POST /api/evidence/verify, in api/_lib/routes.ts) passes the shared check function in.
import type { Db, Job, ObjectStore, Outcome, processJob as ProcessJob } from "../../shared/integrity-core.ts";

export const MiB = 1024 * 1024;
export const MAX_PARTS = 10_000; // S3 limit
export const MIN_PART = 8 * MiB; // above the S3 minimum of 5 MiB
export const URL_TTL_SECONDS = 15 * 60; // upload part links
export const ACCESS_TTL_SECONDS = 5 * 60; // view and download links
export const SIGN_BATCH = 100; // part links per request

export interface EvidenceEnv {
  supabaseUrl: string;
  supabaseKey: string; // publishable key; the member's token carries the authority
  bucket: string;
  maxBytes: number;
  objectLockDays: number | null; // set when the bucket has S3 Object Lock enabled
  kmsKeyId: string | null;
}

export class ApiError extends Error {
  status: number;
  detail?: string;
  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function readEvidenceEnv(source: Record<string, string | undefined>): EvidenceEnv {
  const required = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "EVIDENCE_S3_BUCKET", "EVIDENCE_S3_REGION", "EVIDENCE_S3_ACCESS_KEY_ID", "EVIDENCE_S3_SECRET_ACCESS_KEY"];
  const missing = required.filter((k) => !source[k]);
  if (missing.length) throw new ApiError(503, "Evidence storage is not configured yet. Please contact support.", `Missing environment variables: ${missing.join(", ")}`);
  const lock = source.EVIDENCE_OBJECT_LOCK_DAYS ? Number(source.EVIDENCE_OBJECT_LOCK_DAYS) : null;
  if (lock !== null && (!Number.isInteger(lock) || lock < 1)) throw new ApiError(503, "Evidence storage is misconfigured.", "EVIDENCE_OBJECT_LOCK_DAYS must be a positive whole number");
  const maxBytes = source.EVIDENCE_MAX_BYTES ? Number(source.EVIDENCE_MAX_BYTES) : 5 * 1024 ** 4;
  return {
    supabaseUrl: source.SUPABASE_URL!.replace(/\/$/, ""),
    supabaseKey: source.SUPABASE_PUBLISHABLE_KEY!,
    bucket: source.EVIDENCE_S3_BUCKET!,
    maxBytes,
    objectLockDays: lock,
    kmsKeyId: source.EVIDENCE_KMS_KEY_ID || null,
  };
}

export function s3FromEnv(source: Record<string, string | undefined>): S3Client {
  return new S3Client({
    region: source.EVIDENCE_S3_REGION,
    endpoint: source.EVIDENCE_S3_ENDPOINT || undefined, // unset for AWS; Supabase Storage or MinIO otherwise
    forcePathStyle: source.EVIDENCE_S3_FORCE_PATH_STYLE === "true",
    credentials: { accessKeyId: source.EVIDENCE_S3_ACCESS_KEY_ID!, secretAccessKey: source.EVIDENCE_S3_SECRET_ACCESS_KEY! },
  });
}

// The storage operations this API needs. Tests pass a fake; production wraps the AWS SDK.
export interface Storage {
  createUpload(bucket: string, key: string, contentType: string, retainUntil: Date | null, kmsKeyId: string | null): Promise<string>;
  signPart(bucket: string, key: string, uploadId: string, partNumber: number, ttl: number): Promise<string>;
  listParts(bucket: string, key: string, uploadId: string): Promise<{ PartNumber: number; ETag: string; Size: number }[]>;
  complete(bucket: string, key: string, uploadId: string, parts: CompletedPart[]): Promise<void>;
  abort(bucket: string, key: string, uploadId: string): Promise<void>;
  size(bucket: string, key: string): Promise<number>;
  signGet(bucket: string, key: string, versionId: string | null, disposition: string, ttl: number): Promise<string>;
  // Switches the storage's own legal hold (S3 Object Lock) on or off for one stored version.
  setLegalHold(bucket: string, key: string, versionId: string | null, on: boolean): Promise<void>;
  // Permanently deletes every stored version of one object and reports how many were removed.
  deleteAllVersions(bucket: string, key: string): Promise<number>;
  exists(bucket: string, key: string): Promise<boolean>;
}

export function awsStorage(client: S3Client): Storage {
  return {
    async createUpload(Bucket, Key, ContentType, retainUntil, kmsKeyId) {
      const out = await client.send(new CreateMultipartUploadCommand({
        Bucket, Key, ContentType,
        ...(retainUntil ? { ObjectLockMode: "GOVERNANCE", ObjectLockRetainUntilDate: retainUntil } : {}),
        ...(kmsKeyId ? { ServerSideEncryption: "aws:kms", SSEKMSKeyId: kmsKeyId } : {}),
      }));
      if (!out.UploadId) throw new Error("Storage did not return an upload id");
      return out.UploadId;
    },
    signPart(Bucket, Key, UploadId, PartNumber, expiresIn) {
      return getSignedUrl(client, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn });
    },
    async listParts(Bucket, Key, UploadId) {
      const parts: { PartNumber: number; ETag: string; Size: number }[] = [];
      let marker: string | undefined;
      do {
        const out = await client.send(new ListPartsCommand({ Bucket, Key, UploadId, PartNumberMarker: marker, MaxParts: 1000 }));
        for (const p of out.Parts ?? []) parts.push({ PartNumber: p.PartNumber!, ETag: p.ETag!, Size: p.Size ?? 0 });
        marker = out.IsTruncated ? out.NextPartNumberMarker : undefined;
      } while (marker);
      return parts;
    },
    async complete(Bucket, Key, UploadId, Parts) {
      await client.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts } }));
    },
    async abort(Bucket, Key, UploadId) {
      await client.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId }));
    },
    async size(Bucket, Key) {
      const out = await client.send(new HeadObjectCommand({ Bucket, Key }));
      return out.ContentLength ?? 0;
    },
    signGet(Bucket, Key, versionId, ResponseContentDisposition, expiresIn) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key, VersionId: versionId ?? undefined, ResponseContentDisposition }), { expiresIn });
    },
    async setLegalHold(Bucket, Key, versionId, on) {
      await client.send(new PutObjectLegalHoldCommand({ Bucket, Key, VersionId: versionId ?? undefined, LegalHold: { Status: on ? "ON" : "OFF" } }));
    },
    async deleteAllVersions(Bucket, Key) {
      let versions: { VersionId?: string }[] = [];
      try {
        let keyMarker: string | undefined, versionMarker: string | undefined;
        do {
          const out = await client.send(new ListObjectVersionsCommand({ Bucket, Prefix: Key, KeyMarker: keyMarker, VersionIdMarker: versionMarker }));
          versions = versions.concat([...(out.Versions ?? []), ...(out.DeleteMarkers ?? [])].filter((v) => v.Key === Key));
          keyMarker = out.IsTruncated ? out.NextKeyMarker : undefined;
          versionMarker = out.IsTruncated ? out.NextVersionIdMarker : undefined;
        } while (keyMarker);
      } catch (error) {
        // Storage without versioning support (for example Supabase Storage): one plain delete.
        if (!/NotImplemented|not implemented|Unsupported/i.test(String((error as Error).name) + String((error as Error).message))) throw error;
        await client.send(new DeleteObjectCommand({ Bucket, Key }));
        return 1;
      }
      // Originals are written under GOVERNANCE-mode Object Lock. Only an approved disposal reaches
      // this call, and only the API's storage identity holds s3:BypassGovernanceRetention, so the
      // lock stops everyone else (and a storage legal hold still stops this call too).
      for (const v of versions) await client.send(new DeleteObjectCommand({ Bucket, Key, VersionId: v.VersionId, BypassGovernanceRetention: true }));
      return versions.length;
    },
    async exists(Bucket, Key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket, Key }));
        return true;
      } catch (error) {
        const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return false;
        throw error;
      }
    },
  };
}

// Calls a database function as the signed-in member. PostgREST errors become API errors
// with the database's own message, so the member sees why something was refused.
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export function memberRpc(env: EvidenceEnv, token: string, fetcher: typeof fetch = fetch): Rpc {
  return async (fn, args) => {
    const res = await fetcher(`${env.supabaseUrl}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: env.supabaseKey, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    if (res.ok) return body;
    const code = body?.code as string | undefined;
    const message = (body?.message as string | undefined) ?? "The evidence service refused the request.";
    if (res.status === 401 || code === "PGRST301" || code === "PGRST302") throw new ApiError(401, "Your session has expired. Please sign in again.");
    if (code === "42501") throw new ApiError(403, capitalize(message));
    if (code === "23514" || code === "22P02" || code === "23502") throw new ApiError(400, capitalize(message));
    throw new ApiError(502, "The evidence service is unavailable. Please try again.", `${fn}: ${res.status} ${text.slice(0, 500)}`);
  };
}

function capitalize(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".") : s;
}

export function bearer(request: Request): string {
  const h = request.headers.get("authorization") || "";
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/.exec(h);
  if (!m) throw new ApiError(401, "Please sign in.");
  return m[1];
}

export function partSizeFor(size: number): number {
  const needed = Math.ceil(size / MAX_PARTS);
  return Math.max(MIN_PART, Math.ceil(needed / MiB) * MiB);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const KINDS = ["video", "audio", "image", "document", "other"] as const;

function str(v: unknown, name: string, max: number, required = true): string | null {
  if (v === undefined || v === null || v === "") {
    if (required) throw new ApiError(400, `Missing ${name}.`);
    return null;
  }
  if (typeof v !== "string" || v.length > max) throw new ApiError(400, `Invalid ${name}.`);
  return v.trim();
}
function uuid(v: unknown, name: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new ApiError(400, `Invalid ${name}.`);
  return v;
}
function uploadIdOf(v: unknown): string {
  if (typeof v !== "string" || !v || v.length > 1024) throw new ApiError(400, "Invalid upload id.");
  return v;
}
export function kindFor(mime: string): (typeof KINDS)[number] {
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf" || mime.startsWith("text/") || mime.includes("document") || mime.includes("msword") || mime.includes("spreadsheet")) return "document";
  return "other";
}
// RFC 6266 filename for downloads: an ASCII fallback plus the exact UTF-8 name.
export function contentDisposition(kind: "inline" | "attachment", filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

type Row = Record<string, unknown>;
const first = (v: unknown): Row => {
  const row = Array.isArray(v) ? v[0] : v;
  if (!row || typeof row !== "object") throw new ApiError(502, "The evidence service returned nothing.");
  return row as Row;
};

export interface Deps { env: EvidenceEnv; storage: Storage; rpc: Rpc; now?: () => Date }

// POST /api/evidence/upload-start
// { caseId, title, filename, mimeType, size, sha256, capturedAt?, sourceDevice? }
export async function startUpload(deps: Deps, body: Row) {
  const caseId = uuid(body.caseId, "case");
  const filename = str(body.filename, "file name", 255)!;
  const title = str(body.title, "title", 300, false) || filename;
  const mimeType = str(body.mimeType, "file type", 255, false) || "application/octet-stream";
  const size = body.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new ApiError(400, "Invalid file size.");
  if (size > deps.env.maxBytes) throw new ApiError(413, `This file is larger than the ${formatBytes(deps.env.maxBytes)} limit for this deployment.`);
  const sha256 = typeof body.sha256 === "string" ? body.sha256.toLowerCase() : "";
  if (!HEX64.test(sha256)) throw new ApiError(400, "Invalid SHA-256.");
  const capturedAt = str(body.capturedAt, "capture time", 40, false);
  if (capturedAt && Number.isNaN(Date.parse(capturedAt))) throw new ApiError(400, "Invalid capture time.");
  const sourceDevice = str(body.sourceDevice, "source device", 200, false);

  const row = first(await deps.rpc("begin_evidence_upload", {
    p_case: caseId, p_title: title, p_filename: filename, p_mime_type: mimeType, p_size_bytes: size, p_sha256: sha256,
    p_kind: kindFor(mimeType), p_captured_at: capturedAt, p_source_device: sourceDevice,
  }));
  const evidenceId = String(row.evidence_id);
  const target = first(await deps.rpc("upload_target", { p_evidence: evidenceId }));
  const bucket = String(target.storage_bucket), key = String(target.storage_key);
  if (bucket !== deps.env.bucket) throw new ApiError(503, "Evidence storage is misconfigured.", `Database bucket ${bucket} differs from EVIDENCE_S3_BUCKET`);

  const now = deps.now?.() ?? new Date();
  const retainUntil = deps.env.objectLockDays ? new Date(now.getTime() + deps.env.objectLockDays * 86_400_000) : null;
  const uploadId = await deps.storage.createUpload(bucket, key, mimeType, retainUntil, deps.env.kmsKeyId);
  const partSize = partSizeFor(size);
  return { evidenceId, uploadId, partSize, partCount: Math.ceil(size / partSize) };
}

// POST /api/evidence/upload-parts  { evidenceId, uploadId, partNumbers: number[] }
export async function signParts(deps: Deps, body: Row) {
  const evidenceId = uuid(body.evidenceId, "evidence id");
  const uploadId = uploadIdOf(body.uploadId);
  const nums = body.partNumbers;
  if (!Array.isArray(nums) || !nums.length || nums.length > SIGN_BATCH) throw new ApiError(400, `Ask for 1 to ${SIGN_BATCH} parts at a time.`);
  const target = first(await deps.rpc("upload_target", { p_evidence: evidenceId }));
  const partCount = Math.ceil(Number(target.size_bytes) / partSizeFor(Number(target.size_bytes)));
  for (const n of nums) if (!Number.isInteger(n) || n < 1 || n > partCount) throw new ApiError(400, "Invalid part number.");
  const urls = await Promise.all(nums.map(async (n: number) => ({
    partNumber: n,
    url: await deps.storage.signPart(String(target.storage_bucket), String(target.storage_key), uploadId, n, URL_TTL_SECONDS),
  })));
  return { parts: urls, expiresInSeconds: URL_TTL_SECONDS };
}

// POST /api/evidence/upload-complete  { evidenceId, uploadId }
// The part list comes from storage itself, not from the browser, and must cover the whole file.
export async function completeUpload(deps: Deps, body: Row) {
  const evidenceId = uuid(body.evidenceId, "evidence id");
  const uploadId = uploadIdOf(body.uploadId);
  const target = first(await deps.rpc("upload_target", { p_evidence: evidenceId }));
  const bucket = String(target.storage_bucket), key = String(target.storage_key), expected = Number(target.size_bytes);
  const parts = (await deps.storage.listParts(bucket, key, uploadId)).sort((a, b) => a.PartNumber - b.PartNumber);
  const partCount = Math.ceil(expected / partSizeFor(expected));
  const received = parts.reduce((sum, p) => sum + p.Size, 0);
  if (parts.length !== partCount || parts.some((p, i) => p.PartNumber !== i + 1) || received !== expected) {
    throw new ApiError(409, `Storage has ${parts.length} of ${partCount} parts (${received} of ${expected} bytes). Resume the upload to send the rest.`);
  }
  await deps.storage.complete(bucket, key, uploadId, parts.map((p) => ({ PartNumber: p.PartNumber, ETag: p.ETag })));
  const stored = await deps.storage.size(bucket, key);
  if (stored !== expected) throw new ApiError(502, "Storage reported a different file size. Please contact support.", `${key}: ${stored} != ${expected}`);
  await deps.rpc("complete_evidence_upload", { p_evidence: evidenceId });
  return { evidenceId, status: "verifying" };
}

// POST /api/evidence/upload-cancel  { evidenceId, uploadId?, reason? }
export async function cancelUpload(deps: Deps, body: Row) {
  const evidenceId = uuid(body.evidenceId, "evidence id");
  const reason = str(body.reason, "reason", 2000, false);
  const target = first(await deps.rpc("upload_target", { p_evidence: evidenceId }));
  if (body.uploadId) {
    await deps.storage.abort(String(target.storage_bucket), String(target.storage_key), uploadIdOf(body.uploadId)).catch(() => undefined);
  }
  await deps.rpc("cancel_evidence_upload", { p_evidence: evidenceId, p_reason: reason });
  return { evidenceId, status: "cancelled" };
}

// POST /api/evidence/access  { evidenceId, action: "VIEW" | "DOWNLOAD", reason? }
// The database records the access in the chain of custody before any link is issued.
export async function accessFile(deps: Deps, body: Row) {
  const evidenceId = uuid(body.evidenceId, "evidence id");
  const action = body.action === "DOWNLOAD" ? "DOWNLOAD" : body.action === "VIEW" ? "VIEW" : null;
  if (!action) throw new ApiError(400, "Action must be VIEW or DOWNLOAD.");
  const reason = str(body.reason, "reason", 2000, false);
  const row = first(await deps.rpc("record_evidence_access", { p_evidence: evidenceId, p_action: action, p_reason: reason }));
  const version = typeof row.storage_version_id === "string" && !row.storage_version_id.startsWith("etag:") ? row.storage_version_id : null;
  const disposition = contentDisposition(action === "DOWNLOAD" ? "attachment" : "inline", String(row.original_filename || "evidence"));
  const url = await deps.storage.signGet(String(row.storage_bucket), String(row.storage_key), version, disposition, ACCESS_TTL_SECONDS);
  return { url, sha256: row.sha256, mimeType: row.mime_type, expiresInSeconds: ACCESS_TTL_SECONDS };
}

export function formatBytes(n: number): string {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${Number.isInteger(n) ? n : n.toFixed(1)} ${units[i]}`;
}

// Shared request handling for the api/evidence/* routes.
export async function serveEvidence(
  request: Request,
  source: Record<string, string | undefined>,
  handler: (deps: Deps, body: Row) => Promise<unknown>,
  make: { storage?: Storage; fetcher?: typeof fetch } = {},
): Promise<Response> {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  try {
    if (request.method !== "POST") throw new ApiError(405, "Method not allowed.");
    if (!(request.headers.get("content-type") || "").includes("application/json")) throw new ApiError(415, "Send JSON.");
    const token = bearer(request);
    const env = readEvidenceEnv(source);
    const body = (await request.json().catch(() => { throw new ApiError(400, "Invalid JSON."); })) as Row;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "Invalid JSON.");
    const deps: Deps = { env, storage: make.storage ?? awsStorage(s3FromEnv(source)), rpc: memberRpc(env, token, make.fetcher) };
    return new Response(JSON.stringify(await handler(deps, body)), { status: 200, headers });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.detail) console.error(`[evidence] ${error.status} ${error.message} :: ${error.detail}`);
      return new Response(JSON.stringify({ error: error.message }), { status: error.status, headers });
    }
    console.error("[evidence] unexpected error", error);
    return new Response(JSON.stringify({ error: "Something went wrong. Please try again." }), { status: 500, headers });
  }
}

// Immediate integrity check -----------------------------------------------------------------
// Right after an upload completes, the workspace asks the API to check the file at once, so a
// deployment without a long-running worker still verifies files. The check is the same code the
// worker runs (shared/integrity-core.ts), uses a database role that can only claim jobs and
// record results, and reads the object from storage itself. Files too large for the function's
// time budget are left for the worker.

export interface VerifyDeps extends Deps {
  worker: (Db & { claimFor(evidenceId: string): Promise<Job | null> }) | null;
  objects: ObjectStore;
  check: typeof ProcessJob;
  inlineMaxBytes: number;
  budgetMs: number;
}

// POST /api/evidence/verify  { evidenceId }
export async function verifyNow(deps: VerifyDeps, body: Row) {
  const evidenceId = uuid(body.evidenceId, "evidence id");
  const row = first(await deps.rpc("integrity_status", { p_evidence: evidenceId })); // also checks the member may see it
  const status = String(row.status);
  if (status !== "verifying") return { evidenceId, status };
  if (!deps.worker || Number(row.size_bytes) > deps.inlineMaxBytes) return { evidenceId, status, queued: true };
  const job = await deps.worker.claimFor(evidenceId);
  if (!job) return { evidenceId, status, queued: true }; // the worker already has it
  const outcome = await deps.check(deps.worker, deps.objects, job, {
    bucket: deps.env.bucket,
    deadline: Date.now() + deps.budgetMs,
    log: (event, fields) => console.log(JSON.stringify({ event, ...fields })),
  });
  return outcome ? { evidenceId, status: outcome } : { evidenceId, status, queued: true };
}

export function workerFromEnv(source: Record<string, string | undefined>) {
  if (!source.INTEGRITY_DATABASE_URL) return null;
  const pool = new pg.Pool({ connectionString: source.INTEGRITY_DATABASE_URL, max: 1, application_name: "openpinna-api-integrity" });
  const one = async <T>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows[0] as T | undefined;
  return {
    async claim() { return (await one<Job>("select * from worker.claim_integrity_job()", [])) ?? null; },
    async claimFor(id: string) { return (await one<Job>("select * from worker.claim_integrity_job_for($1)", [id])) ?? null; },
    async record(jobId: string, sha: string | null, size: number | null, version: string | null, error: string | null) {
      return (await one<{ o: Outcome }>("select worker.record_integrity_result($1, $2, $3, $4, $5) as o", [jobId, sha, size, version, error]))!.o;
    },
    async release(jobId: string) { await pool.query("select worker.release_integrity_job($1)", [jobId]); },
  };
}

export function objectStoreFromS3(client: S3Client): ObjectStore {
  return {
    async open(Bucket, Key) {
      const out = await client.send(new GetObjectCommand({ Bucket, Key }));
      if (!out.Body) throw new Error("Storage returned no body");
      return { body: out.Body as unknown as AsyncIterable<Uint8Array>, versionId: out.VersionId ?? null, etag: out.ETag ?? null };
    },
  };
}
