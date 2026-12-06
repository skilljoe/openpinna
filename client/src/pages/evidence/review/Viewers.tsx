// Viewers for the review panel: video (frame stepping, speed, precise time), audio (waveform with
// redaction ranges), images (zoom and pan) and PDF (pdf.js, page by page). Each viewer gives the
// media and its overlay the same box, so boxes in frame fractions line up exactly.
import { ChevronLeft, ChevronRight, Minus, Pause, Play, Plus, RotateCcw, RotateCw, Maximize2 } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { formatClock } from "@/lib/reviewApi";

export type PlayerHandle = { seek(t: number): void; time(): number; pause(): void; duration(): number };
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];

// Shared transport for video and audio: play, jump, step, speed, scrub.
function Transport({ media, t, duration, playing, step, stepLabel }: { media: () => HTMLMediaElement | null; t: number; duration: number; playing: boolean; step: number; stepLabel: string }) {
  const [speed, setSpeed] = useState(1);
  const go = (dt: number) => { const m = media(); if (m) { m.pause(); m.currentTime = Math.min(duration || Infinity, Math.max(0, m.currentTime + dt)); } };
  return <div className="rv-transport">
    <button type="button" onClick={() => { const m = media(); if (m) (m.paused ? m.play() : (m.pause(), Promise.resolve())).catch(() => undefined); }} aria-label={playing ? "Pause" : "Play"}>{playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}</button>
    <button type="button" onClick={() => go(-5)} aria-label="Back 5 seconds"><RotateCcw size={15} aria-hidden /></button>
    <button type="button" onClick={() => go(-step)} aria-label={`Back ${stepLabel}`}><ChevronLeft size={16} aria-hidden /></button>
    <button type="button" onClick={() => go(step)} aria-label={`Forward ${stepLabel}`}><ChevronRight size={16} aria-hidden /></button>
    <button type="button" onClick={() => go(5)} aria-label="Forward 5 seconds"><RotateCw size={15} aria-hidden /></button>
    <input type="range" min={0} max={duration || 0} step={0.001} value={Math.min(t, duration || 0)} aria-label="Position"
      onChange={(e) => { const m = media(); if (m) m.currentTime = Number(e.target.value); }} />
    <output className="rv-clock" aria-label="Current time">{formatClock(t, true)} / {formatClock(duration)}</output>
    <label className="rv-speed"><span className="sr-only">Playback speed</span><select value={speed} onChange={(e) => { const v = Number(e.target.value); setSpeed(v); const m = media(); if (m) m.playbackRate = v; }}>{SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}</select></label>
  </div>;
}

// Keeps `t` in step with the media: every frame while playing (requestVideoFrameCallback where the
// browser has it), and on every seek.
function useMediaClock(ref: React.RefObject<HTMLMediaElement | null>, onTime?: (t: number) => void) {
  const [t, setT] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const cb = useRef(onTime); cb.current = onTime;
  useEffect(() => {
    const m = ref.current;
    if (!m) return;
    let raf = 0, vfc = 0;
    const v = m as HTMLVideoElement & { requestVideoFrameCallback?: (f: (now: number, meta: { mediaTime: number }) => void) => number; cancelVideoFrameCallback?: (h: number) => void };
    const set = (now: number) => { setT(now); cb.current?.(now); };
    const tick = () => { set(m.currentTime); raf = requestAnimationFrame(tick); };
    const frame = (_: number, meta: { mediaTime: number }) => { set(meta.mediaTime); vfc = v.requestVideoFrameCallback!(frame); };
    const start = () => { setPlaying(true); if (v.requestVideoFrameCallback) vfc = v.requestVideoFrameCallback(frame); else raf = requestAnimationFrame(tick); };
    const stop = () => { setPlaying(false); cancelAnimationFrame(raf); if (vfc && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(vfc); set(m.currentTime); };
    const meta = () => setDuration(Number.isFinite(m.duration) ? m.duration : 0);
    const seeked = () => set(m.currentTime);
    m.addEventListener("play", start); m.addEventListener("pause", stop); m.addEventListener("ended", stop);
    m.addEventListener("loadedmetadata", meta); m.addEventListener("durationchange", meta); m.addEventListener("seeked", seeked); m.addEventListener("timeupdate", seeked);
    meta();
    return () => {
      cancelAnimationFrame(raf); if (vfc && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(vfc);
      m.removeEventListener("play", start); m.removeEventListener("pause", stop); m.removeEventListener("ended", stop);
      m.removeEventListener("loadedmetadata", meta); m.removeEventListener("durationchange", meta); m.removeEventListener("seeked", seeked); m.removeEventListener("timeupdate", seeked);
    };
  }, [ref]);
  return { t, duration, playing };
}

function handle(ref: React.RefObject<HTMLMediaElement | null>): PlayerHandle {
  return {
    seek(t) { const m = ref.current; if (m) m.currentTime = Math.max(0, t); },
    time() { return ref.current?.currentTime ?? 0; },
    pause() { ref.current?.pause(); },
    duration() { const d = ref.current?.duration ?? 0; return Number.isFinite(d) ? d : 0; },
  };
}

export const VideoStage = forwardRef<PlayerHandle, { src: string; poster?: string; frameRate?: number | null; onTime?: (t: number) => void; onError?: () => void; overlay?: ReactNode; label: string }>(
  function VideoStage({ src, poster, frameRate, onTime, onError, overlay, label }, ref) {
    const video = useRef<HTMLVideoElement>(null);
    const [aspect, setAspect] = useState("16 / 9");
    useImperativeHandle(ref, () => handle(video), []);
    const { t, duration, playing } = useMediaClock(video, onTime);
    const fps = frameRate && frameRate > 0 && frameRate < 240 ? frameRate : 30;
    return <div className="rv-stage">
      <div className="rv-frame" style={{ aspectRatio: aspect }}>
        <video ref={video} src={src} poster={poster} preload="metadata" playsInline aria-label={label} onError={onError}
          onLoadedMetadata={(e) => { const v = e.currentTarget; if (v.videoWidth && v.videoHeight) setAspect(`${v.videoWidth} / ${v.videoHeight}`); }}
          onClick={(e) => { if (!overlay) { const v = e.currentTarget; (v.paused ? v.play() : (v.pause(), Promise.resolve())).catch(() => undefined); } }} />
        {overlay}
      </div>
      <Transport media={() => video.current} t={t} duration={duration} playing={playing} step={1 / fps} stepLabel={`one frame (1/${Math.round(fps)} s)`} />
    </div>;
  });

export type ShadedRange = { start: number; end: number; mode: "mute" | "tone"; selected?: boolean };
export const AudioStage = forwardRef<PlayerHandle, { src: string; waveform: number[] | null; onTime?: (t: number) => void; onError?: () => void; ranges?: ShadedRange[]; label: string }>(
  function AudioStage({ src, waveform, onTime, onError, ranges = [], label }, ref) {
    const audio = useRef<HTMLAudioElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    useImperativeHandle(ref, () => handle(audio), []);
    const { t, duration, playing } = useMediaClock(audio, onTime);
    const draw = useCallback(() => {
      const c = canvas.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
      c.width = W * dpr; c.height = H * dpr;
      const g = c.getContext("2d")!;
      g.scale(dpr, dpr); g.clearRect(0, 0, W, H);
      if (duration) for (const r of ranges) {
        g.fillStyle = r.mode === "mute" ? (r.selected ? "rgba(163,38,31,.45)" : "rgba(163,38,31,.25)") : (r.selected ? "rgba(216,74,155,.45)" : "rgba(216,74,155,.25)");
        g.fillRect((r.start / duration) * W, 0, ((r.end - r.start) / duration) * W, H);
      }
      const peaks = waveform ?? [];
      g.fillStyle = "#5b3bc4";
      if (peaks.length) {
        const bw = W / peaks.length;
        peaks.forEach((p, i) => { const h = Math.max(1, p * (H - 6)); g.fillRect(i * bw, (H - h) / 2, Math.max(1, bw - 0.5), h); });
      } else {
        g.fillRect(0, H / 2 - 0.5, W, 1);
      }
      if (duration) { g.fillStyle = "#12131a"; g.fillRect((t / duration) * W - 1, 0, 2, H); }
    }, [waveform, ranges, duration, t]);
    useEffect(() => { draw(); }, [draw]);
    useEffect(() => { const o = new ResizeObserver(draw); if (canvas.current) o.observe(canvas.current); return () => o.disconnect(); }, [draw]);
    return <div className="rv-stage">
      <audio ref={audio} src={src} preload="metadata" aria-label={label} onError={onError} />
      <canvas ref={canvas} className="rv-wave" role="slider" tabIndex={0} aria-label="Waveform: click to move the play position" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(t)}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (audio.current && duration) audio.current.currentTime = ((e.clientX - r.left) / r.width) * duration; }}
        onKeyDown={(e) => { if (!audio.current) return; if (e.key === "ArrowLeft") audio.current.currentTime -= 1; if (e.key === "ArrowRight") audio.current.currentTime += 1; }} />
      {!waveform && <small className="rv-note">The waveform appears once the playback copy has been made.</small>}
      <Transport media={() => audio.current} t={t} duration={duration} playing={playing} step={0.1} stepLabel="a tenth of a second" />
    </div>;
  });

// Zoom (fit to 800%) and pan by dragging or scrolling. Pan is off while drawing boxes.
export function ImageStage({ src, alt, overlay, panEnabled }: { src: string; alt: string; overlay?: ReactNode; panEnabled: boolean }) {
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState<string | null>(null);
  const view = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  return <div className="rv-stage">
    <div className="rv-zoom"><button type="button" onClick={() => setZoom((z) => Math.max(1, z / 1.5))} disabled={zoom <= 1} aria-label="Zoom out"><Minus size={14} aria-hidden /></button><span>{Math.round(zoom * 100)}%</span><button type="button" onClick={() => setZoom((z) => Math.min(8, z * 1.5))} disabled={zoom >= 8} aria-label="Zoom in"><Plus size={14} aria-hidden /></button><button type="button" onClick={() => setZoom(1)} aria-label="Fit"><Maximize2 size={14} aria-hidden /></button></div>
    <div ref={view} className={`rv-viewport ${panEnabled && zoom > 1 ? "is-pannable" : ""}`}
      onPointerDown={(e) => { if (!panEnabled || zoom <= 1 || !view.current) return; drag.current = { x: e.clientX, y: e.clientY, sl: view.current.scrollLeft, st: view.current.scrollTop }; }}
      onPointerMove={(e) => { const d = drag.current; if (d && view.current) { view.current.scrollLeft = d.sl - (e.clientX - d.x); view.current.scrollTop = d.st - (e.clientY - d.y); } }}
      onPointerUp={() => { drag.current = null; }} onPointerLeave={() => { drag.current = null; }}>
      <div className="rv-frame" style={{ width: `${zoom * 100}%`, aspectRatio: aspect ?? undefined }}>
        <img src={src} alt={alt} draggable={false} onLoad={(e) => { const i = e.currentTarget; setAspect(`${i.naturalWidth} / ${i.naturalHeight}`); }} />
        {aspect && overlay}
      </div>
    </div>
  </div>;
}

type PdfDoc = import("pdfjs-dist").PDFDocumentProxy;
let pdfjs: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  pdfjs ??= (async () => {
    const lib = await import("pdfjs-dist");
    const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
    lib.GlobalWorkerOptions.workerSrc = worker;
    return lib;
  })();
  return pdfjs;
}

// pdf.js fetches its fonts, character maps and image decoders from this site (see vite.config.ts).
const pdfSource = (url: string) => ({ url, cMapUrl: "/vendor/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/vendor/pdfjs/standard_fonts/", wasmUrl: "/vendor/pdfjs/wasm/" });

// One page at a time, rendered at the screen's resolution and the chosen zoom. Scripts and form
// actions in the PDF are never run: pdf.js does not run them, and no link or form layer is added.
export function PdfStage({ url, page, onPage, onPages, overlay, onError }: { url: string; page: number; onPage: (p: number) => void; onPages?: (n: number) => void; overlay?: (page: number) => ReactNode; onError?: (message: string) => void }) {
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState<string | null>(null);
  const [status, setStatus] = useState("Loading the document…");
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const pagesCb = useRef(onPages); pagesCb.current = onPages;
  const errCb = useRef(onError); errCb.current = onError;

  useEffect(() => {
    let cancelled = false, task: { destroy(): Promise<void> } | null = null;
    setDoc(null); setStatus("Loading the document…");
    loadPdfjs().then((lib) => { const t = lib.getDocument(pdfSource(url)); task = t; return t.promise; })
      .then((d) => { if (cancelled) return; setDoc(d); setStatus(""); pagesCb.current?.(d.numPages); })
      .catch((e) => { if (!cancelled) { const m = e instanceof Error ? e.message : "The document could not be opened."; setStatus(m); errCb.current?.(m); } });
    return () => { cancelled = true; task?.destroy(); };
  }, [url]);

  useEffect(() => {
    if (!doc || !canvas.current || !frame.current) return;
    let task: { cancel(): void; promise: Promise<void> } | null = null, cancelled = false;
    (async () => {
      const p = await doc.getPage(Math.min(Math.max(1, page), doc.numPages));
      if (cancelled) return;
      const base = p.getViewport({ scale: 1 });
      setAspect(`${base.width} / ${base.height}`);
      const cssWidth = frame.current!.parentElement!.clientWidth * zoom;
      const scale = (cssWidth / base.width) * (window.devicePixelRatio || 1);
      const vp = p.getViewport({ scale });
      const c = canvas.current!;
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      task = p.render({ canvas: c, viewport: vp });
      await task.promise.catch(() => undefined);
    })();
    return () => { cancelled = true; task?.cancel(); };
  }, [doc, page, zoom]);

  const n = doc?.numPages ?? 0;
  return <div className="rv-stage">
    <div className="rv-zoom">
      <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page"><ChevronLeft size={14} aria-hidden /></button>
      <label className="rv-page">Page <input type="number" min={1} max={n || 1} value={page} onChange={(e) => onPage(Math.min(n || 1, Math.max(1, Number(e.target.value) || 1)))} /> of {n || "…"}</label>
      <button type="button" onClick={() => onPage(page + 1)} disabled={!n || page >= n} aria-label="Next page"><ChevronRight size={14} aria-hidden /></button>
      <span className="rv-sep" />
      <button type="button" onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))} aria-label="Zoom out"><Minus size={14} aria-hidden /></button><span>{Math.round(zoom * 100)}%</span><button type="button" onClick={() => setZoom((z) => Math.min(4, z * 1.25))} aria-label="Zoom in"><Plus size={14} aria-hidden /></button>
    </div>
    {status && <p className="rv-note" role="status">{status}</p>}
    <div className="rv-viewport">
      <div ref={frame} className="rv-frame is-page" style={{ width: `${zoom * 100}%`, aspectRatio: aspect ?? undefined }}>
        <canvas ref={canvas} aria-label={`Page ${page}`} />
        {aspect && overlay?.(page)}
      </div>
    </div>
  </div>;
}

// Draws a PDF page onto a canvas at a given width, for redaction suggestions on scanned pages.
export async function renderPdfPage(url: string, page: number, width = 1600): Promise<HTMLCanvasElement> {
  const lib = await loadPdfjs();
  const task = lib.getDocument(pdfSource(url));
  const doc = await task.promise;
  try {
    const p = await doc.getPage(page);
    const base = p.getViewport({ scale: 1 });
    const vp = p.getViewport({ scale: width / base.width });
    const c = document.createElement("canvas");
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    await p.render({ canvas: c, viewport: vp }).promise;
    return c;
  } finally { await task.destroy(); }
}
