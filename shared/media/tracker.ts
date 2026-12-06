// Turns per-frame detections (faces, people, screens) into redaction boxes that follow their
// subject. Used by the redaction editor after it has run a detector over sampled frames of a video.
//
// Detection only ever suggests: every suggested box is shown to the reviewer, who checks each one
// across the video, corrects it, adds what was missed and removes what is wrong before rendering.
// Nothing is rendered from a suggestion without a person saving it.
//
// Method: greedy matching by overlap (intersection over union) between each new frame's
// detections and the open tracks of the same label, highest overlap first. A track that finds no
// match for longer than `maxGapSeconds` ends. Each match becomes a keyframe, padded so the box
// covers a little more than the detection (detectors draw tight boxes, and the subject moves
// between samples); keyframes that a straight line between their neighbours already explains are
// dropped, which keeps the specification small without moving the box by more than `tolerance`.

import type { BoxLabel, Keyframe, RedactionBox } from "./spec.js";

export type Rect = { x: number; y: number; w: number; h: number };
export type Detection = Rect & { label: BoxLabel; score: number };
export type DetectionFrame = { t: number; detections: Detection[] };
export type TrackOptions = {
  sampleSeconds: number; // time between sampled frames
  duration: number; // length of the video in seconds
  minScore?: number; // detections below this are ignored (default 0.5)
  minIou?: number; // overlap needed to continue a track (default 0.2)
  maxGapSeconds?: number; // a track ends after this long without a match (default 1)
  pad?: number; // grow each box by this fraction of its size on every side (default 0.15)
  tolerance?: number; // keyframe simplification tolerance, as a fraction of the frame (default 0.01)
  idPrefix?: string;
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

export function iou(a: Rect, b: Rect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

// Grows a box by `pad` of its size on each side and keeps it inside the frame.
export function padRect(r: Rect, pad: number): Rect {
  const x0 = clamp01(r.x - r.w * pad), y0 = clamp01(r.y - r.h * pad);
  const x1 = clamp01(r.x + r.w * (1 + pad)), y1 = clamp01(r.y + r.h * (1 + pad));
  return { x: r6(x0), y: r6(y0), w: r6(Math.max(1e-6, x1 - x0)), h: r6(Math.max(1e-6, y1 - y0)) };
}

// Drops keyframes that lie within `tol` of the straight line between the keyframes kept around them.
export function simplifyKeyframes(k: Keyframe[], tol: number): Keyframe[] {
  if (k.length <= 2) return k.slice();
  const out: Keyframe[] = [k[0]];
  for (let i = 1; i < k.length - 1; i++) {
    const a = out[out.length - 1], b = k[i + 1], m = k[i];
    const f = ((m.t ?? 0) - (a.t ?? 0)) / ((b.t ?? 0) - (a.t ?? 0));
    const off = Math.max(
      Math.abs(a.x + (b.x - a.x) * f - m.x), Math.abs(a.y + (b.y - a.y) * f - m.y),
      Math.abs(a.x + a.w + (b.x + b.w - a.x - a.w) * f - (m.x + m.w)), Math.abs(a.y + a.h + (b.y + b.h - a.y - a.h) * f - (m.y + m.h)),
    );
    if (off > tol) out.push(m);
  }
  out.push(k[k.length - 1]);
  return out;
}

type Track = { label: BoxLabel; hits: { t: number; rect: Rect }[]; lastT: number };

export function trackDetections(frames: DetectionFrame[], opts: TrackOptions): RedactionBox[] {
  const minScore = opts.minScore ?? 0.5, minIou = opts.minIou ?? 0.2, maxGap = opts.maxGapSeconds ?? 1;
  const pad = opts.pad ?? 0.15, tol = opts.tolerance ?? 0.01, prefix = opts.idPrefix ?? "detected";
  const open: Track[] = [];
  const done: Track[] = [];
  for (const frame of [...frames].sort((a, b) => a.t - b.t)) {
    for (let i = open.length - 1; i >= 0; i--) {
      if (frame.t - open[i].lastT > maxGap) done.push(...open.splice(i, 1));
    }
    const dets = frame.detections.filter((d) => d.score >= minScore && d.w > 0 && d.h > 0);
    const pairs: { ti: number; di: number; o: number }[] = [];
    open.forEach((tr, ti) => dets.forEach((d, di) => {
      if (d.label !== tr.label) return;
      const o = iou(tr.hits[tr.hits.length - 1].rect, d);
      if (o >= minIou) pairs.push({ ti, di, o });
    }));
    pairs.sort((a, b) => b.o - a.o);
    const usedT = new Set<number>(), usedD = new Set<number>();
    for (const p of pairs) {
      if (usedT.has(p.ti) || usedD.has(p.di)) continue;
      usedT.add(p.ti); usedD.add(p.di);
      const d = dets[p.di];
      open[p.ti].hits.push({ t: frame.t, rect: { x: d.x, y: d.y, w: d.w, h: d.h } });
      open[p.ti].lastT = frame.t;
    }
    dets.forEach((d, di) => {
      if (!usedD.has(di)) open.push({ label: d.label, hits: [{ t: frame.t, rect: { x: d.x, y: d.y, w: d.w, h: d.h } }], lastT: frame.t });
    });
  }
  done.push(...open);
  const half = opts.sampleSeconds / 2;
  const tracks = done.sort((a, b) => a.hits[0].t - b.hits[0].t || a.hits[0].rect.x - b.hits[0].rect.x);
  return tracks.map((tr, n) => {
    const start = r6(Math.max(0, tr.hits[0].t - half));
    let end = r6(Math.min(opts.duration, tr.hits[tr.hits.length - 1].t + half));
    if (end <= start) end = r6(start + Math.max(opts.sampleSeconds, 0.04));
    const keyframes = simplifyKeyframes(tr.hits.map((h) => ({ t: r6(Math.min(end, Math.max(start, h.t))), ...padRect(h.rect, pad) })), tol);
    return { id: `${prefix}-${tr.label}-${n + 1}`, label: tr.label, source: "detected" as const, start, end, keyframes: keyframes.slice(0, 2000) };
  });
}

// Boxes for a still image or a PDF page: every detection above the score, padded, one position each.
export function stillBoxes(detections: Detection[], opts: { minScore?: number; pad?: number; page?: number; idPrefix?: string } = {}): RedactionBox[] {
  const minScore = opts.minScore ?? 0.5, pad = opts.pad ?? 0.15, prefix = opts.idPrefix ?? "detected";
  return detections.filter((d) => d.score >= minScore && d.w > 0 && d.h > 0).map((d, n) => ({
    id: `${prefix}-${d.label}-${n + 1}`, label: d.label, source: "detected" as const,
    ...(opts.page !== undefined ? { page: opts.page } : {}), keyframes: [padRect(d, pad)],
  }));
}
