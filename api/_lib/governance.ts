// Disclosure, legal holds, disposal and signed manifests for the Evidence System.
//
// Trust model (as in evidence.ts): the database decides. Member requests run database functions
// under the member's own token. Work a member's token must not do runs through the evidence
// service connection (a database role that can only call worker.disclosure_*, worker.*storage*
// and worker.*disposal* functions):
//   * Disclosure recipients have no account. The API passes their link token, IP and browser to
//     the database, which checks the token's hash, expiry and revocation and logs the access.
//   * Storage changes (legal hold on or off, deleting a disposed file) are recorded by the
//     service only after the storage has confirmed them, so a member cannot claim a lock or a
//     deletion that did not happen.

import { createHash, createPrivateKey, createPublicKey, sign as edSign } from "node:crypto";
import pg from "pg";
import { canonicalJson, type Manifest } from "../../shared/custody.js";
import { ApiError, ACCESS_TTL_SECONDS, contentDisposition, type Deps, type Storage } from "./evidence.js";

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function uuid(v: unknown, name: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new ApiError(400, `Invalid ${name}.`);
  return v;
}
function text(v: unknown, name: string, min: number, max: number, required = true): string | null {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
    if (required) throw new ApiError(400, `Missing ${name}.`);
    return null;
  }
  if (typeof v !== "string" || v.trim().length < min || v.length > max) throw new ApiError(400, `The ${name} must be ${min} to ${max} characters.`);
  return v.trim();
}
function token(v: unknown): string {
  if (typeof v !== "string" || !TOKEN.test(v)) throw new ApiError(403, "This disclosure link is invalid, expired or revoked.");
  return v;
}
const first = (v: unknown): Row => {
  const row = Array.isArray(v) ? v[0] : v;
  if (!row || typeof row !== "object") throw new ApiError(502, "The evidence service returned nothing.");
  return row as Row;
};

// Evidence service connection -----------------------------------------------------------------

export interface Service {
  disclosureOpen(token: string, ip: string | null, ua: string | null): Promise<Row>;
  disclosureFile(token: string, evidenceId: string, action: "VIEW" | "DOWNLOAD", ip: string | null, ua: string | null): Promise<Row>;
  disclosureManifest(token: string, ip: string | null, ua: string | null): Promise<Manifest>;
  holdQueue(limit: number): Promise<{ evidence_id: string; storage_bucket: string; storage_key: string; storage_version_id: string | null; want_hold: boolean }[]>;
  recordHold(evidenceId: string, applied: boolean | null, error: string | null): Promise<void>;
  disposalTarget(requestId: string): Promise<{ evidence_id: string; storage_bucket: string | null; storage_key: string | null; storage_version_id: string | null; blocker: string | null }>;
  recordDisposal(requestId: string, error: string | null): Promise<string>;
  disposalDerivatives(requestId: string): Promise<{ derivative_id: string; storage_bucket: string; storage_key: string }[]>;
  recordDerivativesDeleted(requestId: string, derivativeIds: string[]): Promise<number>;
}

// Postgres errors become API errors carrying the database's own message.
function pgError(error: unknown): never {
  const e = error as { code?: string; message?: string };
  const msg = e.message ? e.message[0].toUpperCase() + e.message.slice(1) + (/[.!?]$/.test(e.message) ? "" : ".") : "The evidence service refused the request.";
  if (e.code === "42501") throw new ApiError(403, msg);
  if (e.code === "23514" || e.code === "22P02" || e.code === "23502") throw new ApiError(400, msg);
  throw new ApiError(502, "The evidence service is unavailable. Please try again.", `service: ${e.code ?? ""} ${e.message ?? String(error)}`);
}

export function serviceFromEnv(source: Record<string, string | undefined>): Service | null {
  const url = source.EVIDENCE_SERVICE_DATABASE_URL || source.INTEGRITY_DATABASE_URL;
  if (!url) return null;
  const pool = new pg.Pool({ connectionString: url, max: 2, application_name: "openpinna-api-service" });
  return serviceFromQuery(async (sql, args) => (await pool.query(sql, args)).rows);
}

export function serviceFromQuery(query: (sql: string, args: unknown[]) => Promise<Row[]>): Service {
  const run = async (sql: string, args: unknown[]) => { try { return await query(sql, args); } catch (error) { pgError(error); } };
  return {
    async disclosureOpen(t, ip, ua) { return (await run("select worker.disclosure_open($1, $2, $3) as r", [t, ip, ua]))[0].r as Row; },
    async disclosureFile(t, id, action, ip, ua) { return first(await run("select * from worker.disclosure_file($1, $2, $3, $4, $5)", [t, id, action, ip, ua])); },
    async disclosureManifest(t, ip, ua) { return (await run("select worker.disclosure_manifest($1, $2, $3) as r", [t, ip, ua]))[0].r as Manifest; },
    async holdQueue(limit) { return (await run("select * from worker.storage_hold_queue($1)", [limit])) as never; },
    async recordHold(id, applied, error) { await run("select worker.record_storage_hold($1, $2, $3)", [id, applied, error]); },
    async disposalTarget(id) { return first(await run("select * from worker.disposal_target($1)", [id])) as never; },
    async recordDisposal(id, error) { return (await run("select worker.record_disposal($1, $2) as r", [id, error]))[0].r as string; },
    async disposalDerivatives(id) { return (await run("select * from worker.disposal_derivatives($1)", [id])) as never; },
    async recordDerivativesDeleted(id, ids) { return (await run("select worker.record_derivatives_deleted($1, $2) as r", [id, ids]))[0].r as number; },
  };
}

function requireService(service: Service | null): Service {
  if (!service) throw new ApiError(503, "This part of the evidence service is not configured yet. Please contact support.", "Set EVIDENCE_SERVICE_DATABASE_URL (or INTEGRITY_DATABASE_URL)");
  return service;
}

// Manifest signing ---------------------------------------------------------------------------

export interface Signer { keyId: string; publicKey: string; sign(data: Uint8Array): string }

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

// EVIDENCE_SIGNING_KEY is the base64 of a 32-byte Ed25519 private key seed
// (create one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))").
export function signerFromEnv(source: Record<string, string | undefined>): Signer | null {
  const seedText = source.EVIDENCE_SIGNING_KEY;
  if (!seedText) return null;
  const seed = Buffer.from(seedText, "base64");
  if (seed.length !== 32) throw new ApiError(503, "Manifest signing is misconfigured.", "EVIDENCE_SIGNING_KEY must be the base64 of 32 bytes");
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
  const raw = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
  return {
    keyId: createHash("sha256").update(raw).digest("hex").slice(0, 16),
    publicKey: raw.toString("base64"),
    sign: (data) => edSign(null, data, privateKey).toString("base64"),
  };
}

export function signManifest(manifest: Manifest, signer: Signer | null): Manifest {
  const { signature: _drop, ...body } = manifest;
  if (!signer) return { ...body, signature: null };
  const value = signer.sign(new TextEncoder().encode(canonicalJson(body)));
  return { ...body, signature: { alg: "Ed25519", key_id: signer.keyId, public_key: signer.publicKey, value } };
}

// Storage legal holds ------------------------------------------------------------------------

export type HoldSync = { applied: number; pending: number; errors: string[] };

// Brings each stored file's storage legal hold in line with the holds in the database. Called
// after a hold is placed or released; anything not finished is picked up on the next call.
export async function syncStorageHolds(service: Service, storage: Storage, limit = 50): Promise<HoldSync> {
  const queue = await service.holdQueue(limit);
  const out: HoldSync = { applied: 0, pending: 0, errors: [] };
  for (const item of queue) {
    try {
      const version = item.storage_version_id && !item.storage_version_id.startsWith("etag:") ? item.storage_version_id : null;
      await storage.setLegalHold(item.storage_bucket, item.storage_key, version, item.want_hold);
      await service.recordHold(item.evidence_id, item.want_hold, null);
      out.applied++;
    } catch (error) {
      const e = error as Error;
      const message = `${e.name ?? "Error"}: ${e.message ?? String(error)}`.slice(0, 500);
      await service.recordHold(item.evidence_id, null, message).catch(() => undefined);
      out.pending++;
      if (!out.errors.includes(message)) out.errors.push(message);
    }
  }
  return out;
}

export interface GovernanceDeps extends Deps { service: Service | null; signer: Signer | null }

// POST /api/evidence/hold-place  { caseId? , evidenceId?, reason, authority? }
export async function placeHold(deps: GovernanceDeps, body: Row) {
  const caseId = body.caseId ? uuid(body.caseId, "case") : null;
  const evidenceId = body.evidenceId ? uuid(body.evidenceId, "evidence id") : null;
  if ((caseId === null) === (evidenceId === null)) throw new ApiError(400, "A hold covers either a whole case or one item.");
  const reason = text(body.reason, "reason", 5, 2000)!;
  const authority = text(body.authority, "authority", 0, 500, false);
  const holdId = String(await deps.rpc("place_legal_hold", { p_case: caseId, p_evidence: evidenceId, p_reason: reason, p_authority: authority }));
  const storage = deps.service ? await syncStorageHolds(deps.service, deps.storage) : null;
  return { holdId, storage };
}

// POST /api/evidence/hold-release  { holdId, reason }
export async function releaseHold(deps: GovernanceDeps, body: Row) {
  const holdId = uuid(body.holdId, "hold id");
  const reason = text(body.reason, "reason", 5, 2000)!;
  await deps.rpc("release_legal_hold", { p_hold: holdId, p_reason: reason });
  const storage = deps.service ? await syncStorageHolds(deps.service, deps.storage) : null;
  return { holdId, storage };
}

// POST /api/evidence/hold-sync  {} : retries storage holds that are still pending.
export async function retryHolds(deps: GovernanceDeps) {
  return { storage: await syncStorageHolds(requireService(deps.service), deps.storage) };
}

// POST /api/evidence/dispose  { requestId }
// The database checks the admin, both approvals, holds and retention; the storage deletes every
// version; the service records the result. A failure leaves the request approved, with the error.
export async function carryOutDisposal(deps: GovernanceDeps, body: Row) {
  const requestId = uuid(body.requestId, "request id");
  const service = requireService(deps.service);
  await deps.rpc("authorize_disposal", { p_request: requestId });
  const target = await service.disposalTarget(requestId);
  if (target.blocker || !target.storage_bucket || !target.storage_key) throw new ApiError(409, `This item can no longer be disposed of: ${target.blocker ?? "it has no stored file"}.`);
  const bucket = target.storage_bucket, key = target.storage_key;
  if (bucket !== deps.env.bucket) throw new ApiError(503, "Evidence storage is misconfigured.", `Database bucket ${bucket} differs from EVIDENCE_S3_BUCKET`);
  try {
    // Derived files first (playback copies, thumbnails, redacted copies), each recorded as soon as the
    // storage confirms it, then the original.
    const derived = await service.disposalDerivatives(requestId);
    const deleted: string[] = [];
    try {
      for (const d of derived) {
        if (d.storage_bucket !== deps.env.bucket) throw new Error(`Derived file ${d.derivative_id} is in bucket ${d.storage_bucket}, not ${deps.env.bucket}`);
        await deps.storage.deleteAllVersions(d.storage_bucket, d.storage_key);
        if (await deps.storage.exists(d.storage_bucket, d.storage_key)) throw new Error(`Derived file ${d.derivative_id} is still present after deletion`);
        deleted.push(d.derivative_id);
      }
    } finally {
      if (deleted.length) await service.recordDerivativesDeleted(requestId, deleted);
    }
    const removed = await deps.storage.deleteAllVersions(bucket, key);
    if (await deps.storage.exists(bucket, key)) throw new Error("The object is still present after deletion");
    const status = await service.recordDisposal(requestId, null);
    return { requestId, status, versionsDeleted: removed, derivedFilesDeleted: deleted.length };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const e = error as Error;
    const message = `${e.name ?? "Error"}: ${e.message ?? String(error)}`.slice(0, 1500);
    await service.recordDisposal(requestId, message);
    throw new ApiError(409, `Storage refused to delete the file, so nothing was disposed of: ${message}`);
  }
}

// POST /api/evidence/manifest  { caseId, evidenceIds? }
export async function exportManifest(deps: GovernanceDeps, body: Row) {
  const caseId = uuid(body.caseId, "case");
  const ids = body.evidenceIds;
  if (ids !== undefined && (!Array.isArray(ids) || ids.length > 500)) throw new ApiError(400, "Invalid item list.");
  const manifest = await deps.rpc("evidence_manifest", { p_case: caseId, p_evidence: ids ? ids.map((v) => uuid(v, "evidence id")) : null }) as Manifest;
  return signManifest(manifest, deps.signer);
}

// Disclosure recipients (no account; the link token is the authority) ---------------------------

export interface RecipientDeps { service: Service; storage: Storage; signer: Signer | null; ip: string | null; userAgent: string | null }

// POST /api/disclosure/open  { token }
export async function openDisclosure(deps: RecipientDeps, body: Row) {
  return deps.service.disclosureOpen(token(body.token), deps.ip, deps.userAgent);
}

// POST /api/disclosure/file  { token, evidenceId, action }
export async function disclosureFile(deps: RecipientDeps, body: Row) {
  const action = body.action === "DOWNLOAD" ? "DOWNLOAD" : body.action === "VIEW" ? "VIEW" : null;
  if (!action) throw new ApiError(400, "Action must be VIEW or DOWNLOAD.");
  const row = await deps.service.disclosureFile(token(body.token), uuid(body.evidenceId, "evidence id"), action, deps.ip, deps.userAgent);
  const version = typeof row.storage_version_id === "string" && !row.storage_version_id.startsWith("etag:") ? row.storage_version_id : null;
  const disposition = contentDisposition(action === "DOWNLOAD" ? "attachment" : "inline", String(row.original_filename || "evidence"));
  const url = await deps.storage.signGet(String(row.storage_bucket), String(row.storage_key), version, disposition, ACCESS_TTL_SECONDS);
  return { url, sha256: row.sha256, mimeType: row.mime_type, expiresInSeconds: ACCESS_TTL_SECONDS };
}

// POST /api/disclosure/manifest  { token }
export async function disclosureManifest(deps: RecipientDeps, body: Row) {
  return signManifest(await deps.service.disclosureManifest(token(body.token), deps.ip, deps.userAgent), deps.signer);
}

// The client's address as Vercel reports it (the first hop of x-forwarded-for), if it parses.
export function clientIp(request: Request): string | null {
  const raw = request.headers.get("x-real-ip") || (request.headers.get("x-forwarded-for") || "").split(",")[0];
  const ip = raw.trim();
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : null;
}

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store", "referrer-policy": "no-referrer" };

export async function serveRecipient(
  request: Request,
  make: () => { service: Service | null; storage: Storage; signer: Signer | null },
  handler: (deps: RecipientDeps, body: Row) => Promise<unknown>,
): Promise<Response> {
  try {
    if (request.method !== "POST") throw new ApiError(405, "Method not allowed.");
    if (!(request.headers.get("content-type") || "").includes("application/json")) throw new ApiError(415, "Send JSON.");
    const body = (await request.json().catch(() => { throw new ApiError(400, "Invalid JSON."); })) as Row;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "Invalid JSON.");
    const made = make();
    const deps: RecipientDeps = { service: requireService(made.service), storage: made.storage, signer: made.signer, ip: clientIp(request), userAgent: (request.headers.get("user-agent") || "").slice(0, 500) || null };
    return new Response(JSON.stringify(await handler(deps, body)), { status: 200, headers: JSON_HEADERS });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.detail) console.error(`[disclosure] ${error.status} ${error.message} :: ${error.detail}`);
      return new Response(JSON.stringify({ error: error.message }), { status: error.status, headers: JSON_HEADERS });
    }
    console.error("[disclosure] unexpected error", error);
    return new Response(JSON.stringify({ error: "Something went wrong. Please try again." }), { status: 500, headers: JSON_HEADERS });
  }
}
