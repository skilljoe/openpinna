// Redaction specifications: what to remove from an original, written down before anything is
// rendered. Shared by the redaction editor (browser), the media worker (rendering) and the manifest
// verifier. The database applies the same rules in private.redaction_spec_problem
// (supabase/migrations/20261207000100_review_tools.sql) and is the one that decides; this copy lets
// the editor explain a problem before saving.
//
// Coordinates are fractions of the displayed frame or page (0 to 1), so a specification does not
// depend on the resolution of the file it is applied to. A video box is visible from `start` to `end`
// (seconds); between keyframes its position moves in a straight line, and before the first or after
// the last keyframe it stays where that keyframe puts it. Everything inside a box is replaced with
// solid black: no blur or pixelation, which can sometimes be reversed.

import { canonicalJson, sha256Hex } from "../custody.js";

export type BoxLabel = "face" | "plate" | "screen" | "person" | "document" | "other";
export type Keyframe = { t?: number; x: number; y: number; w: number; h: number };
export type RedactionBox = {
  id: string;
  label: BoxLabel;
  source: "manual" | "detected";
  page?: number;
  start?: number;
  end?: number;
  keyframes: Keyframe[];
};
export type AudioRange = { start: number; end: number; mode: "mute" | "tone" };
export type RedactionSpec = { version: 1; boxes?: RedactionBox[]; audio?: AudioRange[] };
export type MediaKind = "video" | "audio" | "image" | "document" | "other";

export const BOX_LABELS: readonly BoxLabel[] = ["face", "plate", "screen", "person", "document", "other"];
const LIMITS = { boxes: 500, audio: 1000, keyframesPerBox: 2000, keyframes: 20000, seconds: 86400, pages: 10000 };

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownKey = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).find((k) => !allowed.includes(k));

// Why the specification is not acceptable, or null when it is. Same rules and order as the database.
export function specProblem(spec: unknown, kind: MediaKind, mime: string | null): string | null {
  if (!isObj(spec)) return "the specification must be an object";
  const extra = unknownKey(spec, ["version", "boxes", "audio"]);
  if (extra) return `unknown field "${extra}"`;
  if (spec.version !== 1) return "version must be 1";
  if (!["video", "audio", "image", "document"].includes(kind)) return "only video, audio, images and PDF documents can be redacted";
  if (kind === "document" && (mime ?? "").toLowerCase() !== "application/pdf") return "only PDF documents can be redacted";
  const boxes = spec.boxes ?? [];
  const audio = spec.audio ?? [];
  if (!Array.isArray(boxes)) return "boxes must be a list";
  if (!Array.isArray(audio)) return "audio must be a list";
  if (boxes.length > LIMITS.boxes) return "at most 500 boxes";
  if (audio.length > LIMITS.audio) return "at most 1000 audio ranges";
  if (boxes.length + audio.length === 0) return "the redaction removes nothing: add a box or an audio range";
  const visual = kind === "video" || kind === "image" || kind === "document";
  const timed = kind === "video" || kind === "audio";
  if (!visual && boxes.length) return "audio files cannot have boxes";
  if (!timed && audio.length) return "only video and audio can have audio ranges";

  let total = 0;
  for (const box of boxes as unknown[]) {
    if (!isObj(box)) return "each box must be an object";
    const bad = unknownKey(box, ["id", "label", "source", "page", "start", "end", "keyframes"]);
    if (bad) return `unknown box field "${bad}"`;
    if (typeof box.id !== "string" || box.id.length < 1 || box.id.length > 64) return "each box needs an id of 1 to 64 characters";
    const id = box.id;
    if (!BOX_LABELS.includes(box.label as BoxLabel)) return `box ${id}: label must be face, plate, screen, person, document or other`;
    if (box.source !== "manual" && box.source !== "detected") return `box ${id}: source must be manual or detected`;
    if (!Array.isArray(box.keyframes)) return `box ${id}: keyframes must be a list`;
    const n = box.keyframes.length;
    if (n < 1 || n > LIMITS.keyframesPerBox) return `box ${id}: between 1 and 2000 keyframes`;
    total += n;
    if (total > LIMITS.keyframes) return "at most 20000 keyframes in all";
    if (kind === "document") {
      if (!isNum(box.page) || !Number.isInteger(box.page) || box.page < 1 || box.page > LIMITS.pages) return `box ${id}: page must be a whole number from 1`;
    } else if ("page" in box) {
      return `box ${id}: only PDF boxes have a page`;
    }
    if (kind === "video") {
      if (!isNum(box.start) || !isNum(box.end) || box.start < 0 || box.end > LIMITS.seconds || box.end <= box.start) {
        return `box ${id}: start and end must be seconds, with end after start`;
      }
    } else {
      if ("start" in box || "end" in box) return `box ${id}: only video boxes have start and end`;
      if (n !== 1) return `box ${id}: a box on an image or page has exactly one position`;
    }
    let prev: number | null = null;
    for (const kf of box.keyframes as unknown[]) {
      if (!isObj(kf)) return `box ${id}: each keyframe must be an object`;
      const badKf = unknownKey(kf, ["t", "x", "y", "w", "h"]);
      if (badKf) return `box ${id}: unknown keyframe field "${badKf}"`;
      if (!isNum(kf.x) || !isNum(kf.y) || !isNum(kf.w) || !isNum(kf.h)) return `box ${id}: x, y, w and h must be numbers`;
      if (kf.x < 0 || kf.y < 0 || kf.w <= 0 || kf.h <= 0 || kf.x + kf.w > 1.000001 || kf.y + kf.h > 1.000001) {
        return `box ${id}: a box must lie inside the frame (x, y, w, h between 0 and 1)`;
      }
      if (kind === "video") {
        if (!isNum(kf.t)) return `box ${id}: video keyframes need a time t`;
        if (kf.t < (box.start as number) || kf.t > (box.end as number)) return `box ${id}: keyframe times must lie between the box start and end`;
        if (prev !== null && kf.t <= prev) return `box ${id}: keyframe times must increase`;
        prev = kf.t;
      } else if ("t" in kf) {
        return `box ${id}: only video keyframes have a time`;
      }
    }
  }
  for (const range of audio as unknown[]) {
    if (!isObj(range)) return "each audio range must be an object";
    const bad = unknownKey(range, ["start", "end", "mode"]);
    if (bad) return `unknown audio range field "${bad}"`;
    if (!isNum(range.start) || !isNum(range.end) || range.start < 0 || range.end > LIMITS.seconds || range.end <= range.start) {
      return "each audio range needs start and end in seconds, with end after start";
    }
    if (range.mode !== "mute" && range.mode !== "tone") return "an audio range mode must be mute or tone";
  }
  return null;
}

// SHA-256 of the canonical JSON of a specification (keys sorted, no spaces). Recorded with every
// redacted copy and recomputed by the manifest verifier.
export function specSha256(spec: RedactionSpec): Promise<string> {
  return sha256Hex(canonicalJson(spec));
}

// Where a video box is at time t, or null when it is not shown then.
export function boxAt(box: RedactionBox, t: number): { x: number; y: number; w: number; h: number } | null {
  if (box.start !== undefined && box.end !== undefined && (t < box.start || t > box.end)) return null;
  const k = box.keyframes;
  if (k.length === 1 || box.start === undefined) return { x: k[0].x, y: k[0].y, w: k[0].w, h: k[0].h };
  if (t <= (k[0].t ?? 0)) return { x: k[0].x, y: k[0].y, w: k[0].w, h: k[0].h };
  for (let i = 1; i < k.length; i++) {
    const a = k[i - 1], b = k[i];
    const ta = a.t ?? 0, tb = b.t ?? 0;
    if (t <= tb) {
      const f = (t - ta) / (tb - ta);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, w: a.w + (b.w - a.w) * f, h: a.h + (b.h - a.h) * f };
    }
  }
  const last = k[k.length - 1];
  return { x: last.x, y: last.y, w: last.w, h: last.h };
}

// Merges overlapping or touching audio ranges of the same mode into the fewest ranges, for rendering.
export function mergeRanges(ranges: AudioRange[]): AudioRange[] {
  const out: AudioRange[] = [];
  for (const mode of ["mute", "tone"] as const) {
    const sorted = ranges.filter((r) => r.mode === mode).sort((a, b) => a.start - b.start);
    for (const r of sorted) {
      const last = out.length && out[out.length - 1].mode === mode ? out[out.length - 1] : null;
      if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
      else out.push({ ...r });
    }
  }
  return out;
}

// Rounds editor coordinates to 6 decimals (about 1/250 of a pixel on an 8K frame), so stored
// specifications stay short and identical across browsers.
export const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
