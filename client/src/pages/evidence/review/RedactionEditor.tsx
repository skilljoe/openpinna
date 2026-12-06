// Redaction editor. A redaction is a written specification (boxes that follow a subject, muted or
// toned audio ranges) saved as a draft, then rendered by the media worker into a NEW file. The
// original is never altered. Once rendered, the specification is frozen and its SHA-256 is recorded
// with the copy, so anyone can check later exactly what was removed and from which original.
import { Ban, Download, Eye, Film, Loader2, PenSquare, Plus, ScanFace, Square, Trash2, Volume2, VolumeX, Wand2, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { boxAt, BOX_LABELS, specProblem, type AudioRange, type BoxLabel, type MediaKind, type RedactionBox, type RedactionSpec } from "../../../../../shared/media/spec.ts";
import { stillBoxes, trackDetections } from "../../../../../shared/media/tracker.ts";
import { discardRedaction, formatClock, redactedCopyLink, renderRedaction, saveRedaction, type Redaction } from "@/lib/reviewApi";
import type { OverlayBox, Rect } from "./BoxOverlay";

export type Draft = { id: string | null; title: string; purpose: string; spec: RedactionSpec; dirty: boolean };
const LABEL_TEXT: Record<BoxLabel, string> = { face: "Face", plate: "Licence plate", screen: "Screen", person: "Person", document: "Document", other: "Other" };
const STATUS_TEXT: Record<Redaction["status"], string> = { draft: "Draft", queued: "Waiting to render", rendering: "Rendering", ready: "Rendered", failed: "Render failed", discarded: "Discarded" };
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

// Editing state shared by the overlay on the viewer and the editor panel.
export function useRedactionDraft(kind: MediaKind) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [preview, setPreview] = useState(false);
  const [label, setLabel] = useState<BoxLabel>("face");

  const update = useCallback((fn: (spec: RedactionSpec) => RedactionSpec) => setDraft((d) => (d ? { ...d, spec: fn(d.spec), dirty: true } : d)), []);
  const setBox = useCallback((id: string, fn: (b: RedactionBox) => RedactionBox | null) =>
    update((s) => ({ ...s, boxes: (s.boxes ?? []).map((b) => (b.id === id ? fn(b) : b)).filter((b): b is RedactionBox => b !== null) })), [update]);

  const visible = useCallback((t: number, page: number): OverlayBox[] => (draft?.spec.boxes ?? []).flatMap((b) => {
    if (kind === "document" && b.page !== page) return [];
    const rect = kind === "video" ? boxAt(b, t) : b.keyframes[0];
    return rect ? [{ id: b.id, rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h }, label: LABEL_TEXT[b.label], detected: b.source === "detected" }] : [];
  }), [draft, kind]);

  const draw = useCallback((rect: Rect, t: number, page: number, duration: number) => {
    const id = newId("box");
    let box: RedactionBox;
    if (kind === "video") {
      let start = r6(Math.max(0, t)), end = r6(Math.min(duration || t + 5, t + 5));
      if (end - start < 0.04) { start = r6(Math.max(0, end - 5)); }
      box = { id, label, source: "manual", start, end, keyframes: [{ t: r6(Math.min(Math.max(t, start), end)), ...rect }] };
    } else {
      box = { id, label, source: "manual", ...(kind === "document" ? { page } : {}), keyframes: [{ ...rect }] };
    }
    update((s) => ({ ...s, boxes: [...(s.boxes ?? []), box] }));
    setSelected(id);
  }, [kind, label, update]);

  // A move or resize: for video, a keyframe at the current time (the box is extended to include it);
  // for an image or page, the box's only position.
  const change = useCallback((id: string, rect: Rect, t: number) => setBox(id, (b) => {
    if (kind !== "video") return { ...b, keyframes: [{ ...rect }] };
    const tt = r6(t);
    const keyframes = [...b.keyframes.filter((k) => Math.abs((k.t ?? 0) - tt) > 0.0005), { t: tt, ...rect }].sort((a, c) => (a.t ?? 0) - (c.t ?? 0));
    return { ...b, start: Math.min(b.start ?? tt, tt), end: Math.max(b.end ?? tt, tt), keyframes };
  }), [kind, setBox]);

  return { draft, setDraft, selected, setSelected, drawing, setDrawing, preview, setPreview, label, setLabel, update, setBox, visible, draw, change };
}
export type DraftState = ReturnType<typeof useRedactionDraft>;

export function RedactionEditor({ ed, evidenceId, kind, mime, redactions, canWrite, live, time, page, duration, detectSource, onSeek, onViewCopy, onChanged, names }: {
  ed: DraftState; evidenceId: string; kind: MediaKind; mime: string | null; redactions: Redaction[]; canWrite: boolean; live: boolean;
  time: number; page: number; duration: number; detectSource: { kind: "video" | "image" | "pdf"; url: string } | null;
  onSeek: (t: number) => void; onViewCopy: (r: Redaction) => void; onChanged: () => void; names: Record<string, string>;
}) {
  const { draft, setDraft, selected, setSelected, drawing, setDrawing, preview, setPreview, label, setLabel, update, setBox } = ed;
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState<{ id: string; reason: string } | null>(null);
  const [downloading, setDownloading] = useState<{ id: string; reason: string } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [audioMode, setAudioMode] = useState<AudioRange["mode"]>("tone");
  const [detect, setDetect] = useState({ faces: true, people: false, screens: true, every: "0.25", scope: "all" as "all" | "page" | "next30" });
  const [scan, setScan] = useState<{ done: number; total: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const editable = kind === "video" || kind === "image" || kind === "audio" || (kind === "document" && (mime ?? "").toLowerCase() === "application/pdf");
  const visual = kind !== "audio";
  const timed = kind === "video" || kind === "audio";
  const problem = draft ? specProblem(draft.spec, kind, mime) : null;
  const boxes = useMemo(() => [...(draft?.spec.boxes ?? [])].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || (a.start ?? 0) - (b.start ?? 0)), [draft]);
  const sel = draft?.spec.boxes?.find((b) => b.id === selected) ?? null;
  const who = (id: string) => names[id] ?? `Member ${id.slice(0, 8)}`;

  function start(r?: Redaction, asNew = false) {
    setMessage(""); setConfirmClose(false); setSelected(null); setMarkIn(null);
    setDraft(r ? { id: asNew ? null : r.id, title: r.title, purpose: r.purpose, spec: structuredClone(r.spec), dirty: asNew }
      : { id: null, title: "", purpose: "", spec: { version: 1, ...(visual ? { boxes: [] } : {}), ...(timed ? { audio: [] } : {}) }, dirty: false });
    setDrawing(visual && !r);
  }
  function close(force = false) {
    if (draft?.dirty && !force) { setConfirmClose(true); return; }
    abort.current?.abort(); setDraft(null); setSelected(null); setDrawing(false); setPreview(false); setConfirmClose(false);
  }

  // Empty lists are left out of the saved specification.
  const cleanSpec = (s: RedactionSpec): RedactionSpec => ({ version: 1, ...(s.boxes?.length ? { boxes: s.boxes } : {}), ...(s.audio?.length ? { audio: s.audio } : {}) });

  async function save(andRender: boolean) {
    if (!draft) return;
    setBusy(true); setMessage("");
    try {
      const id = await saveRedaction({ evidenceId, redactionId: draft.id, title: draft.title, purpose: draft.purpose, spec: cleanSpec(draft.spec) });
      setDraft({ ...draft, id, dirty: false });
      if (andRender) {
        await renderRedaction(id);
        close(true);
        setMessage("Sent for rendering. The media worker makes a new, redacted file; the original stays exactly as it is.");
      } else setMessage("Draft saved.");
      onChanged();
    } catch (e) { setMessage(errorText(e, "The redaction could not be saved.")); }
    finally { setBusy(false); }
  }

  async function act(work: () => Promise<string | void>, fallback: string) {
    setBusy(true); setMessage("");
    try { const done = await work(); if (done) setMessage(done); onChanged(); }
    catch (e) { setMessage(errorText(e, fallback)); }
    finally { setBusy(false); }
  }

  async function suggest() {
    if (!detectSource || !draft) return;
    const what = { faces: detect.faces, people: detect.people, screens: detect.screens };
    if (!what.faces && !what.people && !what.screens) { setMessage("Choose what to look for."); return; }
    setMessage(""); abort.current = new AbortController();
    setScan({ done: 0, total: 1 });
    try {
      const det = await import("@/lib/detect");
      const prefix = newId("det");
      let found: RedactionBox[] = [];
      if (detectSource.kind === "video") {
        const every = Number(detect.every);
        const range = detect.scope === "next30" ? { from: time, to: time + 30 } : {};
        const { frames, duration: d } = await det.scanVideo(detectSource.url, what, { sampleSeconds: every, ...range, signal: abort.current.signal, onProgress: (done, total) => setScan({ done, total }) });
        found = trackDetections(frames, { sampleSeconds: every, duration: d, idPrefix: prefix });
      } else if (detectSource.kind === "image") {
        found = stillBoxes(await det.scanImage(detectSource.url, what), { idPrefix: prefix });
      } else {
        const { renderPdfPage } = await import("./Viewers");
        const canvas = await renderPdfPage(detectSource.url, page);
        const d = await det.loadDetectors();
        found = stillBoxes(det.detectFrame(d, canvas, what), { page, idPrefix: prefix });
      }
      if (abort.current.signal.aborted) { setMessage("Stopped. Nothing was added."); return; }
      update((s) => ({ ...s, boxes: [...(s.boxes ?? []), ...found] }));
      setMessage(found.length
        ? `${found.length} suggested box${found.length === 1 ? "" : "es"} added, marked with "?". ${detectSource.kind === "video" ? "Check each one through the video, frame by frame where people move quickly" : "Check each one"}: detectors miss small, turned or partly hidden faces and sometimes box the wrong thing. Licence plates are never suggested; mark them yourself.`
        : `Nothing was found. That does not mean there is nothing to redact: check the ${detectSource.kind === "video" ? "recording" : detectSource.kind === "pdf" ? "page" : "picture"} yourself.`);
    } catch (e) { setMessage(errorText(e, "Suggestions could not be made.")); }
    finally { setScan(null); abort.current = null; }
  }

  function addRange(endAt: number) {
    if (markIn == null) return;
    const s = r6(Math.min(markIn, endAt)), e = r6(Math.max(markIn, endAt));
    if (e - s < 0.01) { setMessage("Move the play position to where the range should end, then mark the end."); return; }
    update((spec) => ({ ...spec, audio: [...(spec.audio ?? []), { start: s, end: e, mode: audioMode }].sort((a, b) => a.start - b.start) }));
    setMarkIn(null);
  }

  if (!editable) return null;
  const visibleList = redactions.filter((r) => r.status !== "discarded");
  const discarded = redactions.length - visibleList.length;

  return <div className="rv-panel">
    <div className="rv-panel-top"><PenSquare size={16} aria-hidden /><div><span className="panel-kicker">Redaction</span><strong>Make a redacted copy</strong>
      <small>Mark what must not be seen or heard. Rendering makes a new file with those areas blacked out and those sounds muted or covered by a tone; the original is never changed. Solid black is used, not blur, because blur can sometimes be reversed.</small></div></div>

    {!draft && <>
      {visibleList.length > 0 && <ul className="gov-list">{visibleList.map((r) => <li key={r.id} className={r.status === "failed" ? "is-error" : ""}>
        <div><b>{r.title}</b> · <span className={`ws-status is-${r.status === "ready" ? "verified" : r.status === "failed" ? "failed" : "verifying"}`}>{(r.status === "queued" || r.status === "rendering") && <Loader2 size={11} className="spin" aria-hidden />}{STATUS_TEXT[r.status]}</span></div>
        <small>{r.purpose} · {(r.spec.boxes?.length ?? 0)} box{r.spec.boxes?.length === 1 ? "" : "es"}{timed ? `, ${(r.spec.audio?.length ?? 0)} audio range${r.spec.audio?.length === 1 ? "" : "s"}` : ""} · by {who(r.created_by)}, {new Date(r.updated_at).toLocaleString("en-CA")}{r.spec_sha256 ? ` · specification SHA-256 ${r.spec_sha256.slice(0, 12)}…` : ""}</small>
        {r.last_error && <small className="gov-error">{r.last_error}</small>}
        <div className="gov-actions">
          {r.status === "ready" && r.derivative_id && <>
            <button type="button" className="custody-clear" onClick={() => onViewCopy(r)}><Eye size={13} aria-hidden /> View copy</button>
            {downloading?.id === r.id ? <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => {
              const out = await redactedCopyLink(r.derivative_id!, "DOWNLOAD", downloading.reason);
              const a = document.createElement("a"); a.href = out.url; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove();
              setDownloading(null); return `Download started (${out.filename}). Its SHA-256 should be ${out.sha256}.`;
            }, "Could not download the copy."); }}><input required minLength={5} maxLength={2000} value={downloading.reason} onChange={(e) => setDownloading({ id: r.id, reason: e.target.value })} placeholder="Reason, e.g. media release 24-118" aria-label="Reason for download" /><button className="custody-clear" type="submit" disabled={busy}>Download</button><button type="button" className="link-button" onClick={() => setDownloading(null)}>Cancel</button></form>
              : <button type="button" className="custody-clear" onClick={() => setDownloading({ id: r.id, reason: "" })}><Download size={13} aria-hidden /> Download copy</button>}
          </>}
          {canWrite && live && (r.status === "draft" || r.status === "failed") && <>
            <button type="button" className="custody-clear" onClick={() => start(r)}><PenSquare size={13} aria-hidden /> Edit</button>
            <button type="button" className="custody-clear" disabled={busy} onClick={() => act(async () => { await renderRedaction(r.id); return "Sent for rendering."; }, "Could not start rendering.")}><Film size={13} aria-hidden /> Render</button>
            {discarding?.id === r.id ? <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); act(async () => { await discardRedaction(r.id, discarding.reason); setDiscarding(null); return "Draft discarded. Its record is kept."; }, "Could not discard."); }}><input required minLength={5} maxLength={2000} value={discarding.reason} onChange={(e) => setDiscarding({ id: r.id, reason: e.target.value })} placeholder="Why it is discarded" aria-label="Reason for discarding" /><button className="custody-clear" type="submit" disabled={busy}>Discard</button><button type="button" className="link-button" onClick={() => setDiscarding(null)}>Keep</button></form>
              : <button type="button" className="link-button" onClick={() => setDiscarding({ id: r.id, reason: "" })}><Ban size={13} aria-hidden /> Discard</button>}
          </>}
          {canWrite && live && r.status !== "draft" && r.status !== "failed" && <button type="button" className="link-button" onClick={() => start({ ...r, title: `${r.title} (revised)` }, true)}>Start a new one from this</button>}
        </div>
      </li>)}</ul>}
      {discarded > 0 && <p className="rv-note">{discarded} discarded draft{discarded === 1 ? " is" : "s are"} kept on record.</p>}
      {canWrite && live ? <button type="button" className="button button-dark" onClick={() => start()}><Plus size={15} aria-hidden /> New redaction</button>
        : <p className="rv-note">{live ? "Investigators and admins can make redacted copies." : "Redaction is available for verified items that are not being disposed of."}</p>}
    </>}

    {draft && <div className="rv-editor">
      <div className="gov-row">
        <label>Title<input required maxLength={200} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value, dirty: true })} placeholder="e.g. Public release, faces of bystanders removed" /></label>
        <label>Purpose<input required minLength={5} maxLength={2000} value={draft.purpose} onChange={(e) => setDraft({ ...draft, purpose: e.target.value, dirty: true })} placeholder="e.g. FOI request 2026-0412" /></label>
      </div>

      {visual && <div className="rv-tools" role="toolbar" aria-label="Redaction tools">
        <button type="button" className={`custody-clear ${drawing ? "is-on" : ""}`} aria-pressed={drawing} onClick={() => setDrawing(!drawing)}><Square size={13} aria-hidden /> {drawing ? "Drawing: drag on the picture" : "Draw a box"}</button>
        <label><span className="sr-only">Label for new boxes</span><select value={label} onChange={(e) => setLabel(e.target.value as BoxLabel)}>{BOX_LABELS.map((l) => <option key={l} value={l}>{LABEL_TEXT[l]}</option>)}</select></label>
        <button type="button" className={`custody-clear ${preview ? "is-on" : ""}`} aria-pressed={preview} onClick={() => setPreview(!preview)}><Eye size={13} aria-hidden /> {preview ? "Showing as it will render" : "Preview"}</button>
      </div>}

      {visual && detectSource && <details className="rv-suggest">
        <summary><Wand2 size={13} aria-hidden /> Suggest boxes automatically</summary>
        <p className="rv-note">Runs in this browser; no picture leaves your device. Finds faces (best when they are large and facing the camera), people and screens. It will miss some and box things that are not there, so every suggestion must be checked. Licence plates are not detected.</p>
        <div className="rv-row">
          <label className="checkbox-label"><input type="checkbox" checked={detect.faces} onChange={(e) => setDetect({ ...detect, faces: e.target.checked })} /> Faces</label>
          <label className="checkbox-label"><input type="checkbox" checked={detect.people} onChange={(e) => setDetect({ ...detect, people: e.target.checked })} /> Whole people</label>
          <label className="checkbox-label"><input type="checkbox" checked={detect.screens} onChange={(e) => setDetect({ ...detect, screens: e.target.checked })} /> Screens</label>
          {detectSource.kind === "video" && <>
            <label>Look every<select value={detect.every} onChange={(e) => setDetect({ ...detect, every: e.target.value })}><option value="0.125">⅛ s (slow, follows fast motion)</option><option value="0.25">¼ s</option><option value="0.5">½ s</option><option value="1">1 s (fast)</option></select></label>
            <label>Over<select value={detect.scope} onChange={(e) => setDetect({ ...detect, scope: e.target.value as typeof detect.scope })}><option value="all">the whole video</option><option value="next30">30 s from the play position</option></select></label>
          </>}
          {scan ? <><span className="rv-progress"><ScanFace size={13} aria-hidden /> {scan.done} of {scan.total} frames</span><button type="button" className="link-button" onClick={() => abort.current?.abort()}>Stop</button></>
            : <button type="button" className="custody-clear" onClick={suggest}><ScanFace size={13} aria-hidden /> Find {detectSource.kind === "pdf" ? "on this page" : ""}</button>}
        </div>
      </details>}

      {sel && <div className="rv-selected">
        <strong>Selected: {LABEL_TEXT[sel.label]}{sel.source === "detected" ? " (suggested)" : ""}</strong>
        <div className="rv-row">
          <label><span className="sr-only">Label</span><select value={sel.label} onChange={(e) => setBox(sel.id, (b) => ({ ...b, label: e.target.value as BoxLabel }))}>{BOX_LABELS.map((l) => <option key={l} value={l}>{LABEL_TEXT[l]}</option>)}</select></label>
          {kind === "video" && <>
            <span>Shown {formatClock(sel.start ?? 0, true)} to {formatClock(sel.end ?? 0, true)}</span>
            <button type="button" className="link-button" onClick={() => setBox(sel.id, (b) => { const s = r6(time); if (s >= (b.end ?? 0)) return b; return { ...b, start: s, keyframes: b.keyframes.filter((k) => (k.t ?? 0) >= s).length ? b.keyframes.filter((k) => (k.t ?? 0) >= s) : [{ ...b.keyframes[0], t: s }] }; })}>Start here</button>
            <button type="button" className="link-button" onClick={() => setBox(sel.id, (b) => { const e = r6(time); if (e <= (b.start ?? 0)) return b; return { ...b, end: e, keyframes: b.keyframes.filter((k) => (k.t ?? 0) <= e).length ? b.keyframes.filter((k) => (k.t ?? 0) <= e) : [{ ...b.keyframes[b.keyframes.length - 1], t: e }] }; })}>End here</button>
            <span>{sel.keyframes.length} position{sel.keyframes.length === 1 ? "" : "s"}</span>
            {sel.keyframes.some((k) => Math.abs((k.t ?? 0) - time) < 0.0005) && sel.keyframes.length > 1 && <button type="button" className="link-button" onClick={() => setBox(sel.id, (b) => ({ ...b, keyframes: b.keyframes.filter((k) => Math.abs((k.t ?? 0) - time) >= 0.0005) }))}>Remove the position at this time</button>}
            <button type="button" className="link-button" onClick={() => { const ks = sel.keyframes.map((k) => k.t ?? 0); const next = ks.find((k) => k > time + 0.001); if (next !== undefined) onSeek(next); }}>Next position</button>
          </>}
          <button type="button" className="link-button gov-danger" onClick={() => { setBox(sel.id, () => null); setSelected(null); }}><Trash2 size={13} aria-hidden /> Remove box</button>
        </div>
        {kind === "video" && <small className="rv-note">Pause where the box no longer covers its subject and drag it back into place: that adds a position at that time, and the box moves in a straight line between positions. Step frame by frame to check.</small>}
      </div>}

      {visual && <div className="rv-sub"><strong>Boxes ({boxes.length})</strong>
        {boxes.length ? <ol className="rv-boxes">{boxes.map((b) => <li key={b.id} className={b.id === selected ? "is-selected" : ""}><button type="button" onClick={() => { setSelected(b.id); if (kind === "video" && b.start !== undefined && (time < b.start || time > (b.end ?? 0))) onSeek(b.start); }}>
          {LABEL_TEXT[b.label]}{b.source === "detected" ? " (suggested)" : ""} · {kind === "video" ? `${formatClock(b.start ?? 0)}–${formatClock(b.end ?? 0)}, ${b.keyframes.length} position${b.keyframes.length === 1 ? "" : "s"}` : kind === "document" ? `page ${b.page}` : "on the picture"}
        </button></li>)}</ol> : <p className="rv-note">{drawing ? "Drag on the picture to draw a box." : "No boxes yet."}</p>}
      </div>}

      {timed && <div className="rv-sub"><strong>Audio ({draft.spec.audio?.length ?? 0} range{draft.spec.audio?.length === 1 ? "" : "s"})</strong>
        <div className="rv-row">
          <label><span className="sr-only">How to cover the sound</span><select value={audioMode} onChange={(e) => setAudioMode(e.target.value as AudioRange["mode"])}><option value="tone">Cover with a tone</option><option value="mute">Silence</option></select></label>
          {markIn == null ? <button type="button" className="custody-clear" onClick={() => setMarkIn(time)}>{audioMode === "mute" ? <VolumeX size={13} aria-hidden /> : <Volume2 size={13} aria-hidden />} Mark start at {formatClock(time, true)}</button>
            : <><button type="button" className="custody-clear" onClick={() => addRange(time)}>Mark end at {formatClock(time, true)}</button><span>from {formatClock(markIn, true)}</span><button type="button" className="link-button" onClick={() => setMarkIn(null)}>Cancel</button></>}
        </div>
        {(draft.spec.audio ?? []).length > 0 && <ol className="rv-boxes">{(draft.spec.audio ?? []).map((a, i) => <li key={`${a.start}-${i}`}>
          <button type="button" onClick={() => onSeek(a.start)}>{a.mode === "mute" ? "Silence" : "Tone"} {formatClock(a.start, true)}–{formatClock(a.end, true)}</button>
          <label className="rv-num">Start<input type="number" step={0.01} min={0} value={a.start} onChange={(e) => update((s) => ({ ...s, audio: (s.audio ?? []).map((x, j) => (j === i ? { ...x, start: r6(Number(e.target.value)) } : x)) }))} /></label>
          <label className="rv-num">End<input type="number" step={0.01} min={0} value={a.end} onChange={(e) => update((s) => ({ ...s, audio: (s.audio ?? []).map((x, j) => (j === i ? { ...x, end: r6(Number(e.target.value)) } : x)) }))} /></label>
          <button type="button" className="link-button gov-danger" aria-label="Remove range" onClick={() => update((s) => ({ ...s, audio: (s.audio ?? []).filter((_, j) => j !== i) }))}><X size={13} aria-hidden /></button>
        </li>)}</ol>}
        <small className="rv-note">Each range is widened by 5 thousandths of a second at both ends when rendered, so no edge of a word slips through.</small>
      </div>}

      {problem && <p className="rv-note is-error" role="status">Not ready: {problem}.</p>}
      <div className="ws-form-actions">
        <button type="button" className="custody-clear" disabled={busy || !draft.title.trim() || draft.purpose.trim().length < 5 || Boolean(problem)} onClick={() => save(false)}>Save draft</button>
        <button type="button" className="button button-dark" disabled={busy || !draft.title.trim() || draft.purpose.trim().length < 5 || Boolean(problem)} onClick={() => save(true)}><Film size={15} aria-hidden /> Save and render</button>
        {confirmClose ? <><span>Close without saving your changes?</span><button type="button" className="link-button gov-danger" onClick={() => close(true)}>Close</button><button type="button" className="link-button" onClick={() => setConfirmClose(false)}>Keep editing</button></>
          : <button type="button" className="link-button" onClick={() => close()}>Close</button>}
        {draft.dirty && <span className="rv-note">Unsaved changes</span>}
      </div>
      <small className="rv-note">Duration {formatClock(duration)}. Rendering freezes the specification; after that, changes are made in a new redaction.</small>
    </div>}
    {message && <p className="login-message" role="status">{message}</p>}
  </div>;
}
