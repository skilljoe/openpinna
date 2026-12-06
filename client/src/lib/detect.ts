// Redaction suggestions, computed in the reviewer's browser: faces (MediaPipe BlazeFace) and people
// and screens (EfficientDet-Lite0, COCO classes). The runtime and models are served by this site
// (see vite.config.ts and client/public/models/README.md) and each model's SHA-256 is checked before
// it is loaded. No frame leaves the browser.
//
// These are suggestions only. Detectors miss faces that are small, turned away, blurred or
// partly hidden, and they find things that are not there; the editor says so, and a person checks
// every suggested box before a redaction is rendered. Licence plates are not detected.
import type { FaceDetector, ObjectDetector } from "@mediapipe/tasks-vision";
import { sha256Hex } from "./custodyHash";
import type { Detection } from "../../../shared/media/tracker.ts";

export const MODELS = {
  face: { url: "/models/blaze_face_short_range.tflite", sha256: "b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f" },
  objects: { url: "/models/efficientdet_lite0_int8.tflite", sha256: "0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb" },
} as const;
const OBJECT_LABELS: Record<string, Detection["label"]> = { person: "person", tv: "screen", laptop: "screen", "cell phone": "screen" };

export type Detectors = { face: FaceDetector; objects: ObjectDetector; close(): void };
export type DetectWhat = { faces: boolean; people: boolean; screens: boolean };

async function verifiedModel(model: { url: string; sha256: string }): Promise<Uint8Array> {
  const res = await fetch(model.url, { cache: "force-cache" });
  if (!res.ok) throw new Error(`The detection model could not be loaded (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const got = await sha256Hex(bytes);
  if (got !== model.sha256) throw new Error(`The detection model ${model.url} does not match its published SHA-256, so it was not used.`);
  return bytes;
}

let loading: Promise<Detectors> | null = null;
export function loadDetectors(): Promise<Detectors> {
  loading ??= (async () => {
    const { FilesetResolver, FaceDetector, ObjectDetector } = await import("@mediapipe/tasks-vision");
    const [fileset, faceModel, objectModel] = await Promise.all([
      FilesetResolver.forVisionTasks("/vendor/mediapipe"), verifiedModel(MODELS.face), verifiedModel(MODELS.objects),
    ]);
    const face = await FaceDetector.createFromOptions(fileset, { baseOptions: { modelAssetBuffer: faceModel, delegate: "CPU" }, runningMode: "IMAGE", minDetectionConfidence: 0.5 });
    const objects = await ObjectDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: objectModel, delegate: "CPU" }, runningMode: "IMAGE", scoreThreshold: 0.4, maxResults: 25, categoryAllowlist: Object.keys(OBJECT_LABELS),
    });
    return { face, objects, close() { face.close(); objects.close(); loading = null; } };
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

// Detections on one upright frame (a canvas the caller drew the video frame, image or PDF page on),
// as fractions of the frame.
export function detectFrame(d: Detectors, canvas: HTMLCanvasElement, what: DetectWhat): Detection[] {
  const W = canvas.width, H = canvas.height;
  const out: Detection[] = [];
  const add = (label: Detection["label"], score: number, b: { originX: number; originY: number; width: number; height: number } | undefined) => {
    if (!b || b.width <= 0 || b.height <= 0) return;
    const x = Math.max(0, b.originX / W), y = Math.max(0, b.originY / H);
    const w = Math.min(1 - x, b.width / W), h = Math.min(1 - y, b.height / H);
    if (w > 0 && h > 0) out.push({ label, score, x, y, w, h });
  };
  if (what.faces) out.push(...tiledFaces(d.face, canvas));
  if (what.people || what.screens) {
    for (const det of d.objects.detect(canvas).detections) {
      const c = det.categories[0];
      const label = c ? OBJECT_LABELS[c.categoryName] : undefined;
      if (!label || (label === "person" && !what.people) || (label === "screen" && !what.screens)) continue;
      add(label, c.score, det.boundingBox);
    }
  }
  return out;
}

// The face model looks at a 128-pixel square, so on a whole frame it only finds faces that fill a
// good part of it. To find smaller faces (people across a room, or further from a body camera), the
// frame is also searched in overlapping tiles (a 3 by 3 grid of half-size tiles), and boxes found
// more than once are merged, keeping the most confident.
const tileCanvas = typeof document === "undefined" ? null : document.createElement("canvas");
function tiledFaces(face: FaceDetector, canvas: HTMLCanvasElement): Detection[] {
  const W = canvas.width, H = canvas.height;
  const found: Detection[] = [];
  const run = (source: HTMLCanvasElement, ox: number, oy: number, sw: number, sh: number) => {
    for (const det of face.detect(source).detections) {
      const b = det.boundingBox;
      if (!b || b.width <= 0 || b.height <= 0) continue;
      const x = (ox + (b.originX / source.width) * sw) / W, y = (oy + (b.originY / source.height) * sh) / H;
      const w = ((b.width / source.width) * sw) / W, h = ((b.height / source.height) * sh) / H;
      const cx = Math.max(0, x), cy = Math.max(0, y);
      const cw = Math.min(1 - cx, w - (cx - x)), ch = Math.min(1 - cy, h - (cy - y));
      if (cw > 0 && ch > 0) found.push({ label: "face", score: det.categories[0]?.score ?? 0, x: cx, y: cy, w: cw, h: ch });
    }
  };
  run(canvas, 0, 0, W, H);
  if (tileCanvas && Math.min(W, H) >= 256) {
    const tw = W / 2, th = H / 2;
    tileCanvas.width = Math.round(tw); tileCanvas.height = Math.round(th);
    const g = tileCanvas.getContext("2d", { willReadFrequently: true })!;
    for (const fy of [0, 0.25, 0.5]) for (const fx of [0, 0.25, 0.5]) {
      g.drawImage(canvas, fx * W, fy * H, tw, th, 0, 0, tileCanvas.width, tileCanvas.height);
      run(tileCanvas, fx * W, fy * H, tw, th);
    }
  }
  return mergeDetections(found);
}

// Non-maximum suppression: of boxes that overlap by more than a third (or where one sits inside the
// other), keep the most confident.
export function mergeDetections(list: Detection[]): Detection[] {
  const kept: Detection[] = [];
  for (const d of [...list].sort((a, b) => b.score - a.score)) {
    const dup = kept.some((k) => {
      if (k.label !== d.label) return false;
      const ix = Math.max(0, Math.min(k.x + k.w, d.x + d.w) - Math.max(k.x, d.x)), iy = Math.max(0, Math.min(k.y + k.h, d.y + d.h) - Math.max(k.y, d.y));
      const inter = ix * iy;
      return inter / (k.w * k.h + d.w * d.h - inter) > 0.33 || inter / Math.min(k.w * k.h, d.w * d.h) > 0.5;
    });
    if (!dup) kept.push(d);
  }
  return kept;
}

// Seeks a (hidden) video element to t and waits for the frame.
export function seekTo(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error("The video could not be read for suggestions.")); };
    const cleanup = () => { video.removeEventListener("seeked", done); video.removeEventListener("error", fail); };
    video.addEventListener("seeked", done); video.addEventListener("error", fail);
    video.currentTime = t;
  });
}

// Runs the detectors over a video at `sampleSeconds` intervals. Reports progress, can be stopped.
export async function scanVideo(src: string, what: DetectWhat, opts: { sampleSeconds: number; from?: number; to?: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void }) {
  const d = await loadDetectors();
  const video = document.createElement("video");
  video.crossOrigin = "anonymous"; video.muted = true; video.preload = "auto"; video.playsInline = true; video.src = src;
  await new Promise<void>((resolve, reject) => {
    video.addEventListener("loadeddata", () => resolve(), { once: true });
    video.addEventListener("error", () => reject(new Error("The playback copy could not be loaded for suggestions. If it is stored on another site, that site must allow this one to read it (CORS).")), { once: true });
  });
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const duration = video.duration;
  const from = Math.max(0, opts.from ?? 0), to = Math.min(duration, opts.to ?? duration);
  const times: number[] = [];
  for (let t = from; t <= to + 1e-6; t += opts.sampleSeconds) times.push(Math.min(t, Math.max(0, duration - 0.001)));
  const frames: { t: number; detections: Detection[] }[] = [];
  try {
    for (let i = 0; i < times.length; i++) {
      if (opts.signal?.aborted) break;
      await seekTo(video, times[i]);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({ t: times[i], detections: detectFrame(d, canvas, what) });
      opts.onProgress?.(i + 1, times.length);
    }
  } finally {
    video.removeAttribute("src"); video.load();
  }
  return { frames, duration };
}

// Detections on an image (drawn upright, as the browser shows it).
export async function scanImage(src: string, what: DetectWhat): Promise<Detection[]> {
  const d = await loadDetectors();
  const img = new Image();
  img.crossOrigin = "anonymous"; img.src = src;
  await img.decode().catch(() => { throw new Error("The image could not be loaded for suggestions."); });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
  canvas.getContext("2d")!.drawImage(img, 0, 0);
  return detectFrame(d, canvas, what);
}
