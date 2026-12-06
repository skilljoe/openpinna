// The review panel for one evidence item: the right viewer for its type, its transcript or document
// text, redaction, and the state of its automatic processing. Opening it records one VIEW in the
// item's custody ("Opened in the viewer"); every other action is recorded by the database function
// that performs it.
import { Cpu, FileText, Languages, PenSquare, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { actorNames, type EvidenceItem, type Role } from "@/lib/evidenceApi";
import {
  derivativesFor, documentText, formatClock, mediaInfo, mediaJobs, openViewer, redactedCopyLink, redactionsFor, retryProcessing, transcriptsFor,
  type Derivative, type DocumentText, type MediaInfo, type MediaJob, type Redaction, type Transcript, type ViewerLinks,
} from "@/lib/reviewApi";
import type { MediaKind } from "../../../../../shared/media/spec.ts";
import { BoxOverlay } from "./BoxOverlay";
import { RedactionEditor, useRedactionDraft } from "./RedactionEditor";
import { TranscriptPanel } from "./TranscriptPanel";
import { AudioStage, ImageStage, PdfStage, VideoStage, type PlayerHandle } from "./Viewers";

type Tab = "transcript" | "text" | "redact" | "processing";
type Copy = { url: string; mimeType: string; title: string; sha256: string };
export type Focus = { ms?: number | null; page?: number | null; key: number };

const JOB_TEXT: Record<MediaJob["kind"], string> = { proxy: "Playback copy, thumbnail and waveform", extract_text: "Text extraction (with OCR for scanned pages)", transcribe: "Transcription", redact: "Redaction render" };
const JOB_STATUS: Record<string, string> = { queued: "Waiting", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };
const METHOD_TEXT: Record<DocumentText["method"], string> = { "text-layer": "text from the PDF itself", ocr: "read by OCR from the page image: check it against the page", "plain-text": "plain text file" };
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const fmtBytes = (n: number) => (n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function ReviewPanel({ item, role, focus, onCustodyChanged, onClose }: { item: EvidenceItem; role?: Role; focus: Focus | null; onCustodyChanged: () => void; onClose: () => void }) {
  const kind = (item.kind ?? "other") as MediaKind;
  const mime = (item.mime_type ?? "").toLowerCase();
  const isPdf = kind === "document" && mime === "application/pdf";
  const canWrite = role === "investigator" || role === "admin";
  const live = item.status === "verified";
  const [links, setLinks] = useState<ViewerLinks | null>(null);
  const [linkError, setLinkError] = useState("");
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  const [redactions, setRedactions] = useState<Redaction[]>([]);
  const [derivatives, setDerivatives] = useState<Derivative[]>([]);
  const [docText, setDocText] = useState<DocumentText[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [useOriginal, setUseOriginal] = useState(false);
  const [copy, setCopy] = useState<Copy | null>(null);
  const [time, setTime] = useState(0);
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<Tab>(kind === "video" || kind === "audio" ? "transcript" : kind === "document" ? "text" : "redact");
  const player = useRef<PlayerHandle>(null);
  const ed = useRedactionDraft(kind);
  const custodyCb = useRef(onCustodyChanged); custodyCb.current = onCustodyChanged;

  const open = useCallback(async () => {
    setLinkError("");
    try { setLinks(await openViewer(item.id)); custodyCb.current(); }
    catch (e) { setLinkError(errorText(e, "The file could not be opened.")); }
  }, [item.id]);

  const refresh = useCallback(async () => {
    const [i, j, t, r, d, x] = await Promise.all([mediaInfo(item.id), mediaJobs(item.id), transcriptsFor(item.id), redactionsFor(item.id), derivativesFor(item.id), kind === "document" ? documentText(item.id) : Promise.resolve([])]);
    setInfo(i); setJobs(j); setTranscripts(t); setRedactions(r); setDerivatives(d); setDocText(x);
    const people = [...t.flatMap((v) => [v.created_by ?? "", v.requested_by ?? ""]), ...r.flatMap((v) => [v.created_by, v.updated_by])];
    setNames(await actorNames(people).catch(() => ({})));
  }, [item.id, kind]);

  useEffect(() => {
    setLinks(null); setCopy(null); setUseOriginal(false); setTime(0); setPage(1); setMessage(""); ed.setDraft(null);
    open();
    refresh().catch((e) => setMessage(errorText(e, "Could not load the review details.")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  // While anything is being processed or rendered, check again every 5 seconds. When a playback copy
  // appears for the first time, fetch links again so the viewer can use it.
  const busy = jobs.some((j) => j.status === "queued" || j.status === "running") || redactions.some((r) => r.status === "queued" || r.status === "rendering");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(async () => {
      const hadProxy = derivatives.some((d) => d.kind === "proxy" && !d.disposed_at);
      await refresh().catch(() => undefined);
      const nowProxy = await derivativesFor(item.id).then((d) => d.some((x) => x.kind === "proxy" && !x.disposed_at)).catch(() => hadProxy);
      if (!hadProxy && nowProxy && !links?.files.proxy) open();
      custodyCb.current();
    }, 5000);
    return () => clearInterval(t);
  }, [busy, refresh, derivatives, item.id, links, open]);

  useEffect(() => {
    if (!focus) return;
    if (focus.page) { setPage(focus.page); setTab("text"); }
    if (focus.ms != null) { setTab("transcript"); const go = () => player.current?.seek(focus.ms! / 1000); go(); setTimeout(go, 400); }
  }, [focus]);

  const playable = links ? (useOriginal ? links.files.original : links.files.proxy ?? links.files.original) : null;
  const duration = info?.duration_seconds ? Number(info.duration_seconds) : player.current?.duration() ?? 0;
  const editing = Boolean(ed.draft) && !copy;
  const seek = (t: number) => player.current?.seek(t);
  const detectSource = !links ? null : kind === "video" ? { kind: "video" as const, url: (links.files.proxy ?? links.files.original).url }
    : kind === "image" ? { kind: "image" as const, url: (links.files.proxy ?? links.files.original).url } : isPdf ? { kind: "pdf" as const, url: links.files.original.url } : null;
  const reload = () => { setMessage("The viewing link expired or could not be played. Getting a new one (this is recorded as another view)."); open(); };
  const overlay = editing ? <BoxOverlay boxes={ed.visible(time, page)} editable drawing={ed.drawing} preview={ed.preview} selected={ed.selected} onSelect={ed.setSelected}
    onDraw={(r) => ed.draw(r, player.current?.time() ?? time, page, duration)} onChange={(id, r) => ed.change(id, r, player.current?.time() ?? time)} /> : undefined;
  const audioRanges = editing ? (ed.draft?.spec.audio ?? []) : [];

  async function viewCopy(r: Redaction) {
    if (!r.derivative_id) return;
    setMessage("");
    try {
      const out = await redactedCopyLink(r.derivative_id, "VIEW");
      setCopy({ url: out.url, mimeType: out.mimeType, title: r.title, sha256: out.sha256 }); custodyCb.current();
    } catch (e) { setMessage(errorText(e, "The redacted copy could not be opened.")); }
  }

  function stage() {
    if (linkError) return <p className="rv-note is-error">{linkError} <button type="button" className="link-button" onClick={open}>Try again</button></p>;
    if (!links || !playable) return <p className="rv-note">Opening…</p>;
    const src = copy ?? playable;
    const label = copy ? `Redacted copy: ${copy.title}` : item.title;
    if (src.mimeType.startsWith("video/") || (!copy && kind === "video"))
      return <VideoStage key={src.url} ref={player} src={src.url} poster={copy ? undefined : links.files.thumbnail?.url} frameRate={info?.frame_rate ? Number(info.frame_rate) : null} onTime={setTime} onError={copy ? undefined : reload} overlay={overlay} label={label} />;
    if (src.mimeType.startsWith("audio/") || (!copy && kind === "audio"))
      return <AudioStage key={src.url} ref={player} src={src.url} waveform={copy ? null : info?.waveform ?? null} onTime={setTime} onError={copy ? undefined : reload} ranges={audioRanges} label={label} />;
    if (src.mimeType.startsWith("image/"))
      return <ImageStage key={src.url} src={src.url} alt={label} overlay={overlay} panEnabled={!ed.drawing || !editing} />;
    if (src.mimeType === "application/pdf" || (!copy && isPdf))
      return <PdfStage key={src.url} url={src.url} page={page} onPage={setPage} overlay={() => overlay} onError={(m) => setMessage(`The PDF could not be shown here (${m}).`)} />;
    if (!copy && mime === "text/plain") return <pre className="rv-text">{docText.map((d) => d.text).join("\n") || "The text appears here once it has been read."}</pre>;
    return <p className="rv-note">This type of file cannot be shown in the browser. <a href={src.url} target="_blank" rel="noopener noreferrer">Open it in a new tab</a> (the link works for an hour).</p>;
  }

  const tabs: { id: Tab; label: string; icon: typeof Cpu; show: boolean }[] = [
    { id: "transcript", label: "Transcript", icon: Languages, show: kind === "video" || kind === "audio" },
    { id: "text", label: "Text", icon: FileText, show: kind === "document" },
    { id: "redact", label: "Redact", icon: PenSquare, show: kind === "video" || kind === "audio" || kind === "image" || isPdf },
    { id: "processing", label: "Processing", icon: Cpu, show: true },
  ];
  const pageText = docText.find((d) => d.page === page);
  const failedAuto = jobs.find((j) => (j.kind === "proxy" || j.kind === "extract_text") && j.status === "failed");
  const openAuto = jobs.some((j) => (j.kind === "proxy" || j.kind === "extract_text") && (j.status === "queued" || j.status === "running"));
  const proxyDerivative = derivatives.find((d) => d.kind === "proxy" && !d.disposed_at);

  return <div className="rv">
    <div className="rv-head">
      <div><span className="panel-kicker">Viewer</span><strong>{copy ? `Redacted copy: ${copy.title}` : item.title}</strong>
        <small>{copy ? `This is the redacted copy (SHA-256 ${copy.sha256}). The original is unchanged.`
          : playable === links?.files.proxy ? `Playing the browser-friendly copy made from the verified original (copy SHA-256 ${playable?.sha256.slice(0, 16)}…). Times and frames match the original.`
          : links ? `Showing the verified original (SHA-256 ${links.files.original.sha256.slice(0, 16)}…).` : ""} Opening the viewer is recorded in the custody history.</small></div>
      <div className="rv-head-actions">
        {copy && <button type="button" className="custody-clear" onClick={() => setCopy(null)}>Back to the original</button>}
        {!copy && links?.files.proxy && (kind === "video" || kind === "audio" || kind === "image") && <button type="button" className="link-button" onClick={() => setUseOriginal(!useOriginal)}>{useOriginal ? "Play the browser-friendly copy" : "Play the original file"}</button>}
        <button type="button" className="link-button" onClick={onClose} aria-label="Close the viewer"><X size={15} aria-hidden /> Close</button>
      </div>
    </div>
    {!copy && useOriginal && kind === "video" && <p className="rv-note">Some original formats do not play in every browser; if this one does not, switch back to the browser-friendly copy.</p>}
    <div className="rv-grid">
      <div className="rv-main">{stage()}</div>
      <aside className="rv-side">
        <div className="rv-tabs" role="tablist">{tabs.filter((t) => t.show).map((t) => { const Icon = t.icon; return <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "is-active" : ""} onClick={() => setTab(t.id)}><Icon size={13} aria-hidden /> {t.label}</button>; })}</div>
        {tab === "transcript" && <TranscriptPanel evidenceId={item.id} kind={kind} transcripts={transcripts} jobs={jobs} canWrite={canWrite} live={live} time={time} onSeek={seek} names={names} focusMs={focus?.ms ?? null} onChanged={() => { refresh(); custodyCb.current(); }} />}
        {tab === "text" && <div className="rv-panel">
          <div className="rv-panel-top"><FileText size={16} aria-hidden /><div><span className="panel-kicker">Document text</span><strong>{docText.length ? `${docText.length} page${docText.length === 1 ? "" : "s"} of text` : openAuto ? "Reading the text…" : "No text yet"}</strong><small>Used for search across the case. {isPdf ? "Showing the page open in the viewer." : ""}</small></div></div>
          {isPdf ? (pageText ? <><p className="rv-note">Page {page}: {METHOD_TEXT[pageText.method]}.</p><pre className="rv-text">{pageText.text || "(no text on this page)"}</pre></> : <p className="rv-note">No text was found for page {page}.</p>)
            : docText.length ? docText.map((d) => <pre key={d.page} className="rv-text">{d.text}</pre>) : <p className="rv-note">{mime === "text/plain" || isPdf ? "Text appears here once it has been read." : "Text is read from PDF and plain text files. Other document types are stored and verified, but not yet searchable."}</p>}
        </div>}
        {tab === "redact" && <RedactionEditor ed={ed} evidenceId={item.id} kind={kind} mime={item.mime_type ?? null} redactions={redactions} canWrite={canWrite} live={live} time={time} page={page} duration={duration} detectSource={detectSource} onSeek={seek} onViewCopy={viewCopy} onChanged={() => { refresh(); custodyCb.current(); }} names={names} />}
        {tab === "processing" && <div className="rv-panel">
          <div className="rv-panel-top"><Cpu size={16} aria-hidden /><div><span className="panel-kicker">Processing</span><strong>{busy ? "Working…" : "Automatic processing"}</strong><small>After the integrity check passes, the OpenPinna media worker makes a browser-friendly playback copy and a waveform, and reads text from documents. Every file it makes is recorded with the SHA-256 of the verified original it came from.</small></div></div>
          {info && <dl className="rv-facts">
            {info.duration_seconds != null && <><dt>Length</dt><dd>{formatClock(Number(info.duration_seconds), true)}</dd></>}
            {info.width && info.height && <><dt>Picture</dt><dd>{info.width} × {info.height}{info.frame_rate ? ` · ${Number(info.frame_rate).toFixed(2)} frames a second` : ""}</dd></>}
            {(info.video_codec || info.audio_codec) && <><dt>Encoding</dt><dd>{[info.container, info.video_codec, info.audio_codec].filter(Boolean).join(" · ")}</dd></>}
            {info.audio_channels != null && info.sample_rate && <><dt>Sound</dt><dd>{info.audio_channels} channel{info.audio_channels === 1 ? "" : "s"} · {info.sample_rate} Hz</dd></>}
            {info.page_count != null && <><dt>Pages</dt><dd>{info.page_count}</dd></>}
          </dl>}
          {proxyDerivative && <p className="rv-note">Playback copy: {proxyDerivative.mime_type}, {fmtBytes(proxyDerivative.size_bytes)}, SHA-256 {proxyDerivative.sha256.slice(0, 16)}…, made from {proxyDerivative.source_sha256.slice(0, 16)}…</p>}
          {jobs.length ? <ul className="gov-list">{jobs.map((j) => <li key={j.job_id} className={j.status === "failed" ? "is-error" : j.status === "done" || j.status === "cancelled" ? "is-muted" : ""}>
            <div><b>{JOB_TEXT[j.kind]}</b>{j.language ? ` (${j.language})` : ""} · {JOB_STATUS[j.status] ?? j.status}{j.attempts > 1 ? ` · attempt ${j.attempts}` : ""}</div>
            <small>Asked {new Date(j.created_at).toLocaleString("en-CA")}{j.finished_at ? ` · finished ${new Date(j.finished_at).toLocaleString("en-CA")}` : ""}</small>
            {j.last_error && j.status !== "done" && <small className="gov-error">{j.last_error}</small>}
          </li>)}</ul> : <p className="rv-note">{live ? "Nothing has been processed for this item yet. Processing starts automatically, and needs the media worker to be running." : "Processing starts once the integrity check passes."}</p>}
          {failedAuto && !openAuto && canWrite && live && <button type="button" className="custody-clear" onClick={async () => { try { await retryProcessing(item.id); setMessage("Processing queued again."); await refresh(); } catch (e) { setMessage(errorText(e, "Could not queue processing.")); } }}><RefreshCw size={13} aria-hidden /> Try processing again</button>}
        </div>}
      </aside>
    </div>
    {message && <p className="login-message" role="status">{message}</p>}
  </div>;
}
