// Review tools: links for the viewer and for redacted copies. Every link is issued only after the
// database has recorded the access in the original's chain of custody (open_in_viewer,
// record_derivative_access). Everything else in phase 3 (redaction drafts, transcription requests,
// transcript corrections, search) the workspace calls directly as database functions under the
// member's own token; none of it needs storage access.

import { ApiError, ACCESS_TTL_SECONDS, contentDisposition, type Deps } from "./evidence.js";

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = (v: unknown, name: string) => {
  if (typeof v !== "string" || !UUID.test(v)) throw new ApiError(400, `Invalid ${name}.`);
  return v;
};
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v : v ? [v] : []) as Row[];

// A review session can last; links for playback live for an hour so seeking in a long video keeps
// working. Downloads keep the 5-minute links of record_evidence_access.
export const VIEWER_TTL_SECONDS = 60 * 60;

const versionOf = (v: unknown) => (typeof v === "string" && v && !v.startsWith("etag:") ? v : null);

// POST /api/evidence/viewer  { evidenceId }
// One VIEW event, then inline links to the original, its newest playback copy and thumbnail.
export async function viewerLinks(deps: Deps, body: Row) {
  const evidenceId = uuid(body.evidenceId, "evidence id");
  const found = rows(await deps.rpc("open_in_viewer", { p_evidence: evidenceId }));
  if (!found.some((r) => r.role === "original")) throw new ApiError(502, "The evidence service returned nothing.");
  const out: Record<string, { url: string; sha256: string; mimeType: string; derivativeId: string | null }> = {};
  for (const r of found) {
    const bucket = String(r.storage_bucket);
    if (bucket !== deps.env.bucket) throw new ApiError(503, "Evidence storage is misconfigured.", `Database bucket ${bucket} differs from EVIDENCE_S3_BUCKET`);
    const url = await deps.storage.signGet(bucket, String(r.storage_key), r.role === "original" ? versionOf(r.storage_version_id) : null,
      contentDisposition("inline", r.role === "original" ? "evidence" : `${r.role}`), VIEWER_TTL_SECONDS);
    out[String(r.role)] = { url, sha256: String(r.sha256), mimeType: String(r.mime_type ?? "application/octet-stream"), derivativeId: (r.derivative_id as string) ?? null };
  }
  return { evidenceId, files: out, expiresInSeconds: VIEWER_TTL_SECONDS };
}

// POST /api/evidence/derivative  { derivativeId, action: "VIEW" | "DOWNLOAD", reason? }
export async function derivativeLink(deps: Deps, body: Row) {
  const derivativeId = uuid(body.derivativeId, "file id");
  const action = body.action === "DOWNLOAD" ? "DOWNLOAD" : body.action === "VIEW" ? "VIEW" : null;
  if (!action) throw new ApiError(400, "Action must be VIEW or DOWNLOAD.");
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 2000) : null;
  const r = rows(await deps.rpc("record_derivative_access", { p_derivative: derivativeId, p_action: action, p_reason: reason }))[0];
  if (!r) throw new ApiError(502, "The evidence service returned nothing.");
  const bucket = String(r.storage_bucket);
  if (bucket !== deps.env.bucket) throw new ApiError(503, "Evidence storage is misconfigured.", `Database bucket ${bucket} differs from EVIDENCE_S3_BUCKET`);
  const url = await deps.storage.signGet(bucket, String(r.storage_key), null,
    contentDisposition(action === "DOWNLOAD" ? "attachment" : "inline", String(r.filename || "redacted")), ACCESS_TTL_SECONDS);
  return { url, sha256: r.sha256, mimeType: r.mime_type, filename: r.filename, expiresInSeconds: ACCESS_TTL_SECONDS };
}
