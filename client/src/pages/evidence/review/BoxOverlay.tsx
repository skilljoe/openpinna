// Boxes drawn over a video frame, image or PDF page. Coordinates are fractions of the frame (0 to 1),
// the same as a redaction specification, so the overlay only has to cover the media exactly: the
// stage gives media and overlay the same box (its aspect ratio is the media's).
//
// In edit mode a reviewer can draw a new box (drag on empty space while drawing is on), select a box,
// move it (drag inside) and resize it (drag a corner). Changes are reported when the pointer is
// released; the editor decides what they mean (for video, a keyframe at the current time).
import { useRef, useState } from "react";

export type Rect = { x: number; y: number; w: number; h: number };
export type OverlayBox = { id: string; rect: Rect; label: string; detected: boolean };
type Drag = { kind: "draw" | "move" | "nw" | "ne" | "sw" | "se"; id?: string; x0: number; y0: number; start: Rect };

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const MIN = 0.005;

function normalize(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  const x = clamp(Math.min(a.x, b.x)), y = clamp(Math.min(a.y, b.y));
  return { x, y, w: clamp(Math.max(a.x, b.x)) - x, h: clamp(Math.max(a.y, b.y)) - y };
}

export function BoxOverlay({ boxes, editable, drawing, preview, selected, onSelect, onDraw, onChange }: {
  boxes: OverlayBox[];
  editable: boolean;
  drawing: boolean;
  preview: boolean; // solid black, as the redacted copy will look
  selected: string | null;
  onSelect?: (id: string | null) => void;
  onDraw?: (rect: Rect) => void;
  onChange?: (id: string, rect: Rect) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [live, setLive] = useState<Rect | null>(null);

  const point = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };

  function down(e: React.PointerEvent, kind: Drag["kind"], box?: OverlayBox) {
    if (!editable) return;
    if (kind === "draw" && !drawing) { onSelect?.(null); return; }
    e.preventDefault(); e.stopPropagation();
    ref.current!.setPointerCapture(e.pointerId);
    const p = point(e);
    if (box) onSelect?.(box.id);
    setDrag({ kind, id: box?.id, x0: p.x, y0: p.y, start: box?.rect ?? { x: p.x, y: p.y, w: 0, h: 0 } });
    setLive(box?.rect ?? { x: p.x, y: p.y, w: 0, h: 0 });
  }

  function move(e: React.PointerEvent) {
    if (!drag) return;
    const p = point(e), s = drag.start;
    const dx = p.x - drag.x0, dy = p.y - drag.y0;
    if (drag.kind === "draw") return setLive(normalize({ x: drag.x0, y: drag.y0 }, p));
    if (drag.kind === "move") return setLive({ x: clamp(s.x + dx, 0, 1 - s.w), y: clamp(s.y + dy, 0, 1 - s.h), w: s.w, h: s.h });
    const left = drag.kind === "nw" || drag.kind === "sw", top = drag.kind === "nw" || drag.kind === "ne";
    const a = { x: left ? s.x + s.w : s.x, y: top ? s.y + s.h : s.y };
    setLive(normalize(a, { x: (left ? s.x : s.x + s.w) + dx, y: (top ? s.y : s.y + s.h) + dy }));
  }

  function up(e: React.PointerEvent) {
    if (!drag) return;
    ref.current!.releasePointerCapture(e.pointerId);
    const r = live;
    setDrag(null); setLive(null);
    if (!r || r.w < MIN || r.h < MIN) return;
    const round = { x: +r.x.toFixed(6), y: +r.y.toFixed(6), w: +r.w.toFixed(6), h: +r.h.toFixed(6) };
    if (drag.kind === "draw") onDraw?.(round);
    else if (drag.id) onChange?.(drag.id, round);
  }

  // Moves or resizes the selected box with the keyboard: arrows move it, shift+arrows resize it.
  function key(e: React.KeyboardEvent) {
    if (!editable || !selected) return;
    const b = boxes.find((x) => x.id === selected);
    if (!b) return;
    const step = e.altKey ? 0.001 : 0.01;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    const r = b.rect;
    const next = e.shiftKey
      ? { x: r.x, y: r.y, w: clamp(r.w + d[0], MIN, 1 - r.x), h: clamp(r.h + d[1], MIN, 1 - r.y) }
      : { x: clamp(r.x + d[0], 0, 1 - r.w), y: clamp(r.y + d[1], 0, 1 - r.h), w: r.w, h: r.h };
    onChange?.(b.id, { x: +next.x.toFixed(6), y: +next.y.toFixed(6), w: +next.w.toFixed(6), h: +next.h.toFixed(6) });
  }

  const pct = (r: Rect) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
  return <div ref={ref} className={`rv-overlay ${editable && drawing ? "is-drawing" : ""}`} onPointerDown={(e) => down(e, "draw")} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
    tabIndex={editable ? 0 : -1} onKeyDown={key} aria-label={editable ? "Redaction boxes. Select a box, then use the arrow keys to move it or shift and the arrow keys to resize it." : undefined}>
    {boxes.map((b) => {
      const r = drag && drag.id === b.id && live ? live : b.rect;
      const isSel = selected === b.id;
      return <div key={b.id} className={`rv-box ${preview ? "is-preview" : ""} ${isSel ? "is-selected" : ""} ${b.detected ? "is-detected" : ""}`} style={pct(r)}
        onPointerDown={(e) => down(e, "move", b)} title={`${b.label}${b.detected ? " (suggested)" : ""}`}>
        {!preview && <span className="rv-box-label">{b.label}{b.detected ? " ?" : ""}</span>}
        {editable && isSel && (["nw", "ne", "sw", "se"] as const).map((h) => <span key={h} className={`rv-handle is-${h}`} onPointerDown={(e) => down(e, h, b)} />)}
      </div>;
    })}
    {drag?.kind === "draw" && live && <div className="rv-box is-new" style={pct(live)} />}
  </div>;
}
