// Transcript of a video or audio item: follows playback, jumps to a line when clicked, and keeps
// every version. A machine transcript is never changed in place: a person's correction is saved as a
// new version with a reason, recorded in custody, and older versions stay readable.
import { History, Languages, Pencil, Save, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatClock, requestTranscript, saveTranscriptEdit, segmentsFor, type MediaJob, type Segment, type Transcript } from "@/lib/reviewApi";

const LANG: Record<string, string> = { en: "English", fr: "French", auto: "detect English or French" };
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export function TranscriptPanel({ evidenceId, kind, transcripts, jobs, canWrite, live, time, onSeek, names, focusMs, onChanged }: {
  evidenceId: string; kind: string; transcripts: Transcript[]; jobs: MediaJob[]; canWrite: boolean; live: boolean; time: number;
  onSeek: (seconds: number) => void; names: Record<string, string>; focusMs: number | null; onChanged: () => void;
}) {
  const current = transcripts.find((t) => !t.superseded_at) ?? null;
  const [shownId, setShownId] = useState<string | null>(null);
  const shown = transcripts.find((t) => t.id === shownId) ?? current;
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<Segment[] | null>(null);
  const [note, setNote] = useState("");
  const [language, setLanguage] = useState<"auto" | "en" | "fr">("auto");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const pending = jobs.find((j) => j.kind === "transcribe" && (j.status === "queued" || j.status === "running"));
  const failed = jobs.find((j) => j.kind === "transcribe" && j.status === "failed");

  useEffect(() => { setShownId(null); setEditing(null); }, [evidenceId]);
  useEffect(() => {
    if (!shown) { setSegments([]); return; }
    let active = true;
    setLoading(true);
    segmentsFor(shown.id).then((s) => { if (active) setSegments(s); }).catch((e) => { if (active) setMessage(errorText(e, "Could not load the transcript.")); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [shown?.id]);

  const ms = time * 1000;
  const activeIdx = useMemo(() => segments.findIndex((s) => ms >= s.start_ms && ms < Math.max(s.end_ms, s.start_ms + 1)), [segments, ms]);
  const focusIdx = useMemo(() => (focusMs == null ? -1 : segments.findIndex((s) => s.start_ms === focusMs)), [segments, focusMs]);
  useEffect(() => {
    const idx = focusIdx >= 0 ? focusIdx : activeIdx;
    if (idx < 0 || editing || filter) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-idx="${segments[idx]?.idx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, focusIdx, editing, filter, segments]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? segments.filter((s) => s.text.toLowerCase().includes(q) || (s.speaker ?? "").toLowerCase().includes(q)) : segments;
  }, [segments, filter]);

  async function ask() {
    setBusy(true); setMessage("");
    try { await requestTranscript(evidenceId, language); setMessage("Transcription requested. It runs on the OpenPinna media worker; this panel updates when it is done."); onChanged(); }
    catch (e) { setMessage(errorText(e, "Could not request a transcript.")); }
    finally { setBusy(false); }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || !current) return;
    setBusy(true); setMessage("");
    try {
      const cleaned = editing.filter((s) => s.text.trim()).map((s) => ({ start_ms: s.start_ms, end_ms: s.end_ms, speaker: s.speaker?.trim() || null, text: s.text.trim(), words: null }));
      await saveTranscriptEdit(current.id, cleaned, note.trim());
      setEditing(null); setNote(""); setShownId(null);
      setMessage("Saved as a new version. The earlier version is kept, and the change is recorded in the custody history.");
      onChanged();
    } catch (err) { setMessage(errorText(err, "The correction could not be saved.")); }
    finally { setBusy(false); }
  }

  const who = (id: string | null) => (id ? names[id] ?? `Member ${id.slice(0, 8)}` : "");
  const describe = (t: Transcript) => t.source === "machine"
    ? `Version ${t.version} · machine transcript (${LANG[t.language]}) · ${t.engine ?? ""}${t.model ? `, model ${t.model}` : ""}`
    : `Version ${t.version} · corrected by ${who(t.created_by)} (${LANG[t.language]})`;

  if (kind !== "video" && kind !== "audio") return null;
  return <div className="rv-panel">
    <div className="rv-panel-top"><Languages size={16} aria-hidden /><div><span className="panel-kicker">Transcript</span>
      <strong>{shown ? describe(shown) : pending ? "Transcribing…" : "No transcript yet"}</strong>
      {shown && <small>{shown.segment_count} lines · made {new Date(shown.created_at).toLocaleString("en-CA")}{shown.text_sha256 ? ` · text SHA-256 ${shown.text_sha256.slice(0, 12)}…` : ""}{shown.note ? ` · reason: ${shown.note}` : ""}{shown.superseded_at ? " · an older version" : ""}</small>}
      {shown?.text_deleted_at && <small>The text of this transcript was deleted when the file was disposed of. Its record remains.</small>}
      {shown?.source === "machine" && <small>Machine transcripts make mistakes, especially with overlapping voices, noise and names. Check against the recording before relying on a line.</small>}
    </div></div>

    {!current && !pending && canWrite && live && <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); ask(); }}>
      <label><span className="sr-only">Language</span><select value={language} onChange={(e) => setLanguage(e.target.value as typeof language)}><option value="auto">Detect English or French</option><option value="en">English</option><option value="fr">French</option></select></label>
      <button className="custody-clear" type="submit" disabled={busy}>Transcribe</button>
    </form>}
    {pending && <p className="rv-note" role="status">A transcript ({LANG[pending.language ?? "auto"]}) is {pending.status === "running" ? "being made now" : "waiting for the media worker"}.</p>}
    {failed && !current && !pending && <p className="rv-note is-error">The last transcription failed: {failed.last_error ?? "unknown error"}.</p>}
    {!current && !pending && !canWrite && <p className="rv-note">Investigators and admins can ask for a transcript.</p>}

    {shown && !editing && <>
      <div className="rv-row">
        <label className="rv-filter"><span className="sr-only">Find in transcript</span><input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find in this transcript" /></label>
        {transcripts.length > 1 && <button type="button" className="link-button" onClick={() => setShowVersions((v) => !v)}><History size={13} aria-hidden /> {transcripts.length} versions</button>}
        {canWrite && live && shown.id === current?.id && !shown.text_deleted_at && <button type="button" className="custody-clear" onClick={() => { setEditing(segments.map((s) => ({ ...s }))); setNote(""); }}><Pencil size={13} aria-hidden /> Correct</button>}
        {pending == null && canWrite && live && current && <button type="button" className="link-button" disabled={busy} onClick={ask} title="Make a fresh machine transcript; the current one is kept as an older version">Transcribe again</button>}
      </div>
      {showVersions && <ul className="gov-list">{transcripts.map((t) => <li key={t.id} className={t.id === shown.id ? "" : "is-muted"}><div><button type="button" className="link-button" onClick={() => setShownId(t.id === current?.id ? null : t.id)}>{describe(t)}</button></div><small>{new Date(t.created_at).toLocaleString("en-CA")}{t.note ? ` · ${t.note}` : ""}{t.superseded_at ? ` · replaced ${new Date(t.superseded_at).toLocaleString("en-CA")}` : " · current"}</small></li>)}</ul>}
      {loading ? <p className="rv-note">Loading…</p> : <ol ref={list} className="rv-lines">{visible.map((s) => <li key={s.idx} data-idx={s.idx} className={`${segments[activeIdx]?.idx === s.idx ? "is-active" : ""} ${segments[focusIdx]?.idx === s.idx ? "is-focus" : ""}`}>
        <button type="button" onClick={() => onSeek(s.start_ms / 1000)}><time>{formatClock(s.start_ms / 1000)}</time>{s.speaker && <b>{s.speaker}</b>}<span className={s.confidence != null && s.confidence < 0.5 ? "is-unsure" : ""} title={s.confidence != null ? `Confidence ${Math.round(s.confidence * 100)}%` : undefined}>{s.text}</span></button>
      </li>)}</ol>}
    </>}

    {editing && <form className="rv-edit" onSubmit={save}>
      <p className="rv-note">Edit the words or the speaker of any line. Times stay as recorded; empty lines are removed. Saving makes a new version and keeps this one.</p>
      <ol className="rv-lines is-editing">{editing.map((s, i) => <li key={s.idx} className={segments[activeIdx]?.idx === s.idx ? "is-active" : ""}>
        <button type="button" className="link-button" onClick={() => onSeek(s.start_ms / 1000)}>{formatClock(s.start_ms / 1000)}</button>
        <input className="rv-speaker" value={s.speaker ?? ""} maxLength={100} placeholder="Speaker" aria-label={`Speaker at ${formatClock(s.start_ms / 1000)}`} onChange={(e) => setEditing(editing.map((x, j) => (j === i ? { ...x, speaker: e.target.value } : x)))} />
        <textarea value={s.text} maxLength={5000} rows={Math.max(1, Math.ceil(s.text.length / 70))} aria-label={`Text at ${formatClock(s.start_ms / 1000)}`} onChange={(e) => setEditing(editing.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
      </li>)}</ol>
      <div className="ws-inline-form"><label><span className="sr-only">What you changed and why</span><input required minLength={5} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you changed and why, e.g. corrected street names after listening" /></label>
        <button className="custody-clear" type="submit" disabled={busy}><Save size={13} aria-hidden /> Save new version</button><button type="button" className="link-button" onClick={() => setEditing(null)}><X size={13} aria-hidden /> Cancel</button></div>
    </form>}
    {message && <p className="login-message" role="status">{message}</p>}
  </div>;
}
