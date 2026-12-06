// Review tools client: viewer links, processing status, transcripts, redactions and search.
// Reads go through row-level security; every change is a database function that re-checks the
// member's role and the item's state (see supabase/migrations/20261207000100_review_tools.sql).
// Links to stored files come from the API only after the access is recorded in custody.
import type { RedactionSpec } from "../../../shared/media/spec.ts";
import { evidenceApi, rpc, supabase } from "./evidenceApi";

export type ViewerFile = { url: string; sha256: string; mimeType: string; derivativeId: string | null };
export type ViewerLinks = { evidenceId: string; files: { original: ViewerFile; proxy?: ViewerFile; thumbnail?: ViewerFile }; expiresInSeconds: number };
export type MediaInfo = {
  evidence_id: string; container: string | null; duration_seconds: number | null; width: number | null; height: number | null; frame_rate: number | null;
  video_codec: string | null; audio_codec: string | null; audio_channels: number | null; sample_rate: number | null; page_count: number | null; waveform: number[] | null;
};
export type MediaJob = { job_id: string; kind: "proxy" | "extract_text" | "transcribe" | "redact"; status: string; attempts: number; last_error: string | null; redaction_id: string | null; language: string | null; requested_by: string | null; created_at: string; finished_at: string | null };
export type Transcript = {
  id: string; evidence_id: string; version: number; language: "en" | "fr"; source: "machine" | "human"; engine: string | null; model: string | null; model_sha256: string | null;
  based_on: string | null; segment_count: number; text_sha256: string | null; note: string | null; requested_by: string | null; created_by: string | null; created_at: string; superseded_at: string | null; text_deleted_at: string | null;
};
export type Word = { start_ms: number; end_ms: number; text: string; p?: number };
export type Segment = { idx: number; start_ms: number; end_ms: number; speaker: string | null; text: string; confidence: number | null; words: Word[] | null };
export type DocumentText = { page: number; method: "text-layer" | "ocr" | "plain-text"; text: string };
export type Redaction = {
  id: string; evidence_id: string; title: string; purpose: string; spec: RedactionSpec; spec_sha256: string | null; status: "draft" | "queued" | "rendering" | "ready" | "failed" | "discarded";
  derivative_id: string | null; last_error: string | null; discard_reason: string | null; created_by: string; created_at: string; updated_by: string; updated_at: string; rendered_at: string | null;
};
export type Derivative = { id: string; evidence_id: string; kind: "proxy" | "thumbnail" | "redacted"; redaction_id: string | null; sha256: string; size_bytes: number; mime_type: string; source_sha256: string; details: Record<string, unknown> | null; created_at: string; disposed_at: string | null };
export type SearchHit = { evidence_id: string; case_id: string | null; evidence_title: string; source: "transcript" | "document" | "note" | "item"; transcript_id: string | null; start_ms: number | null; end_ms: number | null; page: number | null; chain_index: number | null; snippet: string; rank: number };

const must = <T,>({ data, error }: { data: T | null; error: { message: string } | null }): T => {
  if (error) throw new Error(error.message);
  return data as T;
};

// One VIEW event in the original's custody, then inline links (valid for an hour) to the original
// and its playback copy and thumbnail when they exist.
export const openViewer = (evidenceId: string) => evidenceApi<ViewerLinks>("viewer", { evidenceId });
// A redacted copy: VIEW (inline) or DOWNLOAD (with a reason), recorded in the original's custody.
export const redactedCopyLink = (derivativeId: string, action: "VIEW" | "DOWNLOAD", reason?: string) =>
  evidenceApi<{ url: string; sha256: string; mimeType: string; filename: string; expiresInSeconds: number }>("derivative", { derivativeId, action, reason });

export async function mediaInfo(evidenceId: string): Promise<MediaInfo | null> {
  return must(await supabase().from("media_info").select("evidence_id, container, duration_seconds, width, height, frame_rate, video_codec, audio_codec, audio_channels, sample_rate, page_count, waveform").eq("evidence_id", evidenceId).maybeSingle()) as MediaInfo | null;
}
export const mediaJobs = (evidenceId: string) => rpc<MediaJob[]>("media_jobs_for", { p_evidence: evidenceId });
export const retryProcessing = (evidenceId: string) => rpc<void>("retry_media_processing", { p_evidence: evidenceId });

export async function transcriptsFor(evidenceId: string): Promise<Transcript[]> {
  return must(await supabase().from("transcripts").select("*").eq("evidence_id", evidenceId).order("version", { ascending: false })) ?? [];
}
export async function segmentsFor(transcriptId: string): Promise<Segment[]> {
  const out: Segment[] = [];
  // Long recordings can have thousands of segments; read them in pages.
  for (let from = 0; ; from += 1000) {
    const page = must(await supabase().from("transcript_segments").select("idx, start_ms, end_ms, speaker, text, confidence, words")
      .eq("transcript_id", transcriptId).order("idx").range(from, from + 999)) as Segment[];
    out.push(...page);
    if (page.length < 1000) return out;
  }
}
export const requestTranscript = (evidenceId: string, language: "en" | "fr" | "auto") => rpc<string>("request_transcription", { p_evidence: evidenceId, p_language: language });
export const saveTranscriptEdit = (baseId: string, segments: Omit<Segment, "idx" | "confidence">[], note: string) =>
  rpc<string>("save_transcript_edit", {
    p_base: baseId, p_note: note,
    p_segments: segments.map((s) => ({ start_ms: s.start_ms, end_ms: s.end_ms, text: s.text, ...(s.speaker ? { speaker: s.speaker } : {}) })),
  });

export async function documentText(evidenceId: string): Promise<DocumentText[]> {
  return must(await supabase().from("document_texts").select("page, method, text").eq("evidence_id", evidenceId).order("page")) ?? [];
}

export async function redactionsFor(evidenceId: string): Promise<Redaction[]> {
  return must(await supabase().from("redactions").select("*").eq("evidence_id", evidenceId).order("created_at", { ascending: false })) ?? [];
}
export async function redactionsForItems(evidenceIds: string[]): Promise<Redaction[]> {
  if (!evidenceIds.length) return [];
  return must(await supabase().from("redactions").select("*").in("evidence_id", evidenceIds).eq("status", "ready").order("rendered_at", { ascending: false })) ?? [];
}
export async function derivativesFor(evidenceId: string): Promise<Derivative[]> {
  return must(await supabase().from("derivatives").select("id, evidence_id, kind, redaction_id, sha256, size_bytes, mime_type, source_sha256, details, created_at, disposed_at")
    .eq("evidence_id", evidenceId).order("created_at", { ascending: false })) ?? [];
}
export const saveRedaction = (input: { evidenceId: string; redactionId: string | null; title: string; purpose: string; spec: RedactionSpec }) =>
  rpc<string>("save_redaction", { p_evidence: input.evidenceId, p_redaction: input.redactionId, p_title: input.title, p_purpose: input.purpose, p_spec: input.spec });
export const renderRedaction = (redactionId: string) => rpc<string>("render_redaction", { p_redaction: redactionId });
export const discardRedaction = (redactionId: string, reason: string) => rpc<void>("discard_redaction", { p_redaction: redactionId, p_reason: reason });

export const searchEvidence = (query: string, caseId: string | null, limit = 50) => rpc<SearchHit[]>("search_evidence", { p_query: query, p_case: caseId, p_limit: limit });

// Splits a search snippet marked with [[ and ]] into plain and highlighted parts, so the page can
// show it without ever inserting HTML.
export function snippetParts(snippet: string): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  const re = /\[\[([\s\S]*?)\]\]/g;
  let last = 0;
  for (let m = re.exec(snippet); m; m = re.exec(snippet)) {
    if (m.index > last) out.push({ text: snippet.slice(last, m.index), hit: false });
    out.push({ text: m[1], hit: true });
    last = m.index + m[0].length;
  }
  if (last < snippet.length) out.push({ text: snippet.slice(last), hit: false });
  return out;
}

export const formatClock = (seconds: number, withMs = false) => {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  const base = `${h ? `${h}:` : ""}${h ? String(m).padStart(2, "0") : m}:${String(sec).padStart(2, "0")}`;
  return withMs ? `${base}.${String(Math.floor((s % 1) * 1000)).padStart(3, "0")}` : base;
};
