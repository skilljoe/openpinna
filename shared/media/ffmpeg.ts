// ffmpeg and ffprobe command lines for the media worker: probing, browser playback copies,
// thumbnails, waveform peaks, transcription audio, and redaction rendering. Only argument lists and
// filter graphs are built here (no processes are started), so every piece can be unit-tested.
//
// Timing: without -copyts, ffmpeg shifts every stream by the file's start time, so a filter's `t`
// is seconds from the start of the file, the same clock as a browser's video.currentTime on the
// playback copy. Redaction times in a specification use that clock.
//
// Orientation: ffmpeg applies a video's rotation and a photo's EXIF orientation while decoding (as
// browsers do when displaying), so coordinates are relative to the upright picture in both.

import { mergeRanges, type AudioRange, type RedactionBox, type RedactionSpec } from "./spec.js";

export type ProbeInfo = {
  container: string | null;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  frame_rate: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  audio_channels: number | null;
  sample_rate: number | null;
  audio_streams: number;
  has_video: boolean;
  rotation: number;
  details: Record<string, unknown>;
};

export const probeArgs = (input: string) => ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", input];

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const rate = (v: unknown): number | null => {
  if (typeof v !== "string") return null;
  const [a, b] = v.split("/").map(Number);
  const r = b ? a / b : a;
  return Number.isFinite(r) && r > 0 && r < 1000 ? Math.round(r * 1000) / 1000 : null;
};

type ProbeStream = Record<string, unknown> & { codec_type?: string; tags?: Record<string, string>; side_data_list?: Array<Record<string, unknown>>; disposition?: Record<string, number> };

// Reads ffprobe's JSON. Width and height are of the upright picture (after rotation).
export function parseProbe(json: string): ProbeInfo {
  const data = JSON.parse(json) as { format?: Record<string, unknown>; streams?: ProbeStream[] };
  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.filter((s) => s.codec_type === "audio");
  let rotation = 0;
  if (video) {
    const side = video.side_data_list?.find((d) => typeof d.rotation === "number");
    const r = side ? Number(side.rotation) : Number(video.tags?.rotate ?? 0);
    rotation = ((Math.round(r / 90) * 90) % 360 + 360) % 360;
  }
  let width = num(video?.width), height = num(video?.height);
  if (rotation === 90 || rotation === 270) [width, height] = [height, width];
  const format = data.format ?? {};
  const duration = num(format.duration) ?? num(video?.duration) ?? num(audio[0]?.duration);
  const tags = (format.tags ?? {}) as Record<string, string>;
  const keep = ["creation_time", "location", "com.apple.quicktime.location.ISO6709", "com.apple.quicktime.make", "com.apple.quicktime.model", "make", "model", "encoder"];
  const details: Record<string, unknown> = {
    format_name: format.format_name ?? null,
    bit_rate: num(format.bit_rate),
    start_time: num(format.start_time),
    streams: streams.map((s) => ({ index: s.index, type: s.codec_type, codec: s.codec_name ?? null, profile: s.profile ?? null })),
    tags: Object.fromEntries(Object.entries(tags).filter(([k]) => keep.includes(k)).map(([k, v]) => [k, String(v).slice(0, 200)])),
  };
  return {
    container: typeof format.format_name === "string" ? format.format_name.slice(0, 200) : null,
    duration_seconds: duration !== null ? Math.round(duration * 1000) / 1000 : null,
    width: width && width > 0 ? width : null,
    height: height && height > 0 ? height : null,
    frame_rate: video ? rate(video.avg_frame_rate) ?? rate(video.r_frame_rate) : null,
    video_codec: (video?.codec_name as string) ?? null,
    audio_codec: (audio[0]?.codec_name as string) ?? null,
    audio_channels: num(audio[0]?.channels),
    sample_rate: num(audio[0]?.sample_rate),
    audio_streams: audio.length,
    has_video: Boolean(video),
    rotation,
    details,
  };
}

const common = ["-hide_banner", "-nostdin", "-v", "error", "-y"];
const strip = ["-map_metadata", "-1", "-map_chapters", "-1"];

// Browser playback copy: H.264 and AAC in MP4 with the index at the front, so playback can start and
// seek before the whole file arrives. Video longer than 1920 pixels is scaled down; audio-only files
// become AAC in an M4A. The playback copy is for reviewing; the original stays the evidence.
export function proxyArgs(input: string, output: string, info: ProbeInfo): { args: string[]; mime: string; ext: string } {
  if (info.has_video) {
    return {
      args: [...common, "-i", input, "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale='min(1920,iw)':-2:flags=bicubic,format=yuv420p",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-movflags", "+faststart", ...strip, output],
      mime: "video/mp4", ext: "mp4",
    };
  }
  return {
    args: [...common, "-i", input, "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", ...strip, output],
    mime: "audio/mp4", ext: "m4a",
  };
}

// A full-size JPEG of a photo whose format browsers cannot show (for example TIFF or BMP).
export const imageProxyArgs = (input: string, output: string) =>
  [...common, "-i", input, "-frames:v", "1", "-q:v", "2", ...strip, output];

export const BROWSER_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"];

// A 480-pixel-wide JPEG: a frame a tenth of the way in (at most 3 s) for video, the picture for photos.
export function thumbnailArgs(input: string, output: string, info: ProbeInfo): string[] {
  const at = info.duration_seconds ? Math.min(3, info.duration_seconds * 0.1) : 0;
  const seek = info.duration_seconds && info.duration_seconds > 1 ? ["-ss", at.toFixed(3)] : [];
  return [...common, ...seek, "-i", input, "-frames:v", "1", "-vf", "scale='min(480,iw)':-2", "-q:v", "4", ...strip, output];
}

// Mono 8 kHz 16-bit raw samples, for the waveform display.
export const waveformArgs = (input: string, output: string) => [...common, "-i", input, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-c:a", "pcm_s16le", output];

// Peak level (0 to 1, three decimals) of each of `buckets` equal slices of little-endian 16-bit
// samples, read in chunks so hours of audio never sit in memory at once.
export async function peaks(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, totalBytes: number, buckets = 2000): Promise<number[]> {
  const samples = Math.floor(totalBytes / 2);
  if (!samples) return [];
  const n = Math.min(buckets, samples);
  const out: number[] = new Array(n).fill(0);
  let i = 0;
  let carry: number | null = null;
  const take = (lo: number, hi: number) => {
    if (i >= samples) return;
    let v = (hi << 8) | lo;
    if (v & 0x8000) v -= 0x10000;
    const b = Math.min(n - 1, Math.floor((i * n) / samples));
    const a = Math.abs(v) / 32768;
    if (a > out[b]) out[b] = a;
    i++;
  };
  for await (const chunk of chunks) {
    let j = 0;
    if (carry !== null && chunk.length) { take(carry, chunk[0]); carry = null; j = 1; }
    for (; j + 1 < chunk.length; j += 2) take(chunk[j], chunk[j + 1]);
    if (j < chunk.length) carry = chunk[j];
  }
  return out.map((v) => Math.round(Math.min(1, v) * 1000) / 1000);
}

// 16 kHz mono 16-bit WAV, the input whisper.cpp expects.
export const transcriptionAudioArgs = (input: string, output: string) =>
  [...common, "-i", input, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", output];

// Redaction ------------------------------------------------------------------------------------------

// Boxes are widened by this many pixels on every side, so rounding and chroma subsampling can never
// leave a sliver of the area uncovered.
export const BOX_PAD_PX = 2;
// Muted ranges are widened by this many seconds on each side: audio is processed in frames of 64
// samples (1.3 ms at 48 kHz), and the margin keeps the edge of a word from slipping through.
export const AUDIO_PAD_S = 0.005;
// Keyframes per overlay. Longer tracks are split into consecutive overlays, each switched on only for
// its own stretch of time, which keeps every expression short.
const CHUNK = 24;

const f6 = (v: number) => {
  const s = (Math.round(v * 1e6) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
};

// A piecewise-linear expression of t through (t_i, v_i), constant before the first and after the last.
export function lerpExpr(points: Array<{ t: number; v: number }>): string {
  if (points.length === 1) return f6(points[0].v);
  let expr = f6(points[points.length - 1].v);
  for (let i = points.length - 1; i >= 1; i--) {
    const a = points[i - 1], b = points[i];
    const seg = `${f6(a.v)}+(${f6(b.v - a.v)})*(t-${f6(a.t)})/${f6(b.t - a.t)}`;
    expr = `if(lt(t,${f6(b.t)}),${seg},${expr})`;
  }
  return `if(lt(t,${f6(points[0].t)}),${f6(points[0].v)},${expr})`;
}

type Overlay = { start: number; end: number; x: string; y: string; w: string; h: string };

// One or more overlays for a video box: each covers a run of keyframes and the time between them.
export function boxOverlays(box: RedactionBox, width: number, height: number): Overlay[] {
  const kfs = box.keyframes.map((k) => ({ ...k, t: k.t ?? 0 }));
  const start = box.start ?? 0, end = box.end ?? 86400;
  const out: Overlay[] = [];
  for (let i = 0; i < kfs.length; i += CHUNK - 1) {
    const part = kfs.slice(i, i + CHUNK);
    if (i > 0 && part.length < 2) break;
    const from = i === 0 ? start : part[0].t;
    const to = i + CHUNK >= kfs.length ? end : part[part.length - 1].t;
    const px = (key: "x" | "y" | "w" | "h") => lerpExpr(part.map((k) => ({ t: k.t, v: k[key] })));
    out.push({
      start: from, end: to,
      x: `floor(${width}*(${px("x")}))-${BOX_PAD_PX}`,
      y: `floor(${height}*(${px("y")}))-${BOX_PAD_PX}`,
      w: `max(2,ceil(${width}*(${px("w")}))+${2 * BOX_PAD_PX + 1})`,
      h: `max(2,ceil(${height}*(${px("h")}))+${2 * BOX_PAD_PX + 1})`,
    });
  }
  return out;
}

const between = (ranges: Array<{ start: number; end: number }>) =>
  ranges.map((r) => `between(t,${f6(Math.max(0, r.start - AUDIO_PAD_S))},${f6(r.end + AUDIO_PAD_S)})`).join("+");

// The audio part of a redaction graph for one input audio stream. Every range (mute or tone) silences
// the original; tone ranges then add a 1 kHz tone (ffmpeg's sine source, at -18 dBFS) so a listener
// can tell something was removed.
export function audioChain(input: string, output: string, ranges: AudioRange[], sampleRate: number, duration: number, tag: string): string[] {
  const merged = mergeRanges(ranges);
  if (!merged.length) return [`[${input}]anull[${output}]`];
  const all = between(merged);
  const tones = merged.filter((r) => r.mode === "tone");
  const lines = [`[${input}]asetnsamples=n=64:p=0,volume=volume=0:enable='${all}'[${tag}m]`];
  if (!tones.length) {
    lines.push(`[${tag}m]anull[${output}]`);
    return lines;
  }
  lines.push(`sine=frequency=1000:sample_rate=${sampleRate}:duration=${f6(duration + 1)},asetnsamples=n=64:p=0,volume=volume=0:enable='not(${between(tones)})'[${tag}t]`);
  lines.push(`[${tag}m][${tag}t]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[${output}]`);
  return lines;
}

export type RenderPlan = { graph: string; args: string[]; mime: string; ext: string };

// Video (with its audio streams) or audio-only redaction. The graph goes in a script file
// (-filter_complex_script), so its length is not limited by the command line.
export function redactionPlan(spec: RedactionSpec, info: ProbeInfo, input: string, graphFile: string, output: string): RenderPlan {
  const boxes = spec.boxes ?? [];
  const audio = spec.audio ?? [];
  const lines: string[] = [];
  const maps: string[] = [];
  const duration = info.duration_seconds ?? 86400;
  if (info.has_video) {
    if (!info.width || !info.height) throw new Error("The video's frame size could not be read, so boxes cannot be placed");
    const fps = Math.max(30, Math.min(120, Math.ceil(info.frame_rate ?? 30)));
    let current = "0:v:0";
    let n = 0;
    for (const box of boxes) {
      for (const o of boxOverlays(box, info.width, info.height)) {
        const next = `v${n}`;
        lines.push(`color=c=black:s=16x16:r=${fps},format=rgba,scale=w='${o.w}':h='${o.h}':eval=frame[b${n}]`);
        lines.push(`[${current}][b${n}]overlay=x='${o.x}':y='${o.y}':eval=frame:shortest=1:repeatlast=0:enable='between(t,${f6(o.start)},${f6(o.end)})'[${next}]`);
        current = next;
        n++;
      }
    }
    lines.push(`[${current}]format=yuv420p[vout]`);
    maps.push("-map", "[vout]");
  } else if (boxes.length) {
    throw new Error("Boxes need a picture, and this file has no video stream");
  }
  if (audio.length && !info.audio_streams) throw new Error("The redaction has audio ranges, but the file has no audio");
  for (let i = 0; i < info.audio_streams; i++) {
    lines.push(...audioChain(`0:a:${i}`, `a${i}`, audio, info.sample_rate ?? 48000, duration, `x${i}`));
    maps.push("-map", `[a${i}]`);
  }
  const video = info.has_video;
  return {
    graph: lines.join(";\n"),
    args: [...common, "-i", input, "-filter_complex_script", graphFile, ...maps,
      ...(video ? ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p"] : ["-vn"]),
      ...(info.audio_streams ? ["-c:a", "aac", "-b:a", "192k"] : []),
      "-movflags", "+faststart", ...strip, "-fflags", "+bitexact", output],
    mime: video ? "video/mp4" : "audio/mp4",
    ext: video ? "mp4" : "m4a",
  };
}

// Solid black boxes on one picture (a photo, or a PDF page rendered to PNG). Positions are written
// against the decoded picture's own size (iw, ih), so a photo turned upright by its EXIF orientation is
// boxed in the same coordinates the browser showed.
export function pictureRedactionArgs(boxes: RedactionBox[], input: string, output: string, jpeg: boolean): string[] {
  const filters = boxes.map((b) => {
    const k = b.keyframes[0];
    return `drawbox=x='max(0,floor(iw*${f6(k.x)})-${BOX_PAD_PX})':y='max(0,floor(ih*${f6(k.y)})-${BOX_PAD_PX})'`
      + `:w='ceil(iw*${f6(k.w)})+${2 * BOX_PAD_PX + 1}':h='ceil(ih*${f6(k.h)})+${2 * BOX_PAD_PX + 1}':color=black@1:t=fill`;
  });
  return [...common, "-i", input, "-frames:v", "1", ...(filters.length ? ["-vf", filters.join(",")] : []),
    ...(jpeg ? ["-q:v", "2"] : ["-pix_fmt", "rgb24"]), ...strip, output];
}
