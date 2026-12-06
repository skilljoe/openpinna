import { test } from "node:test";
import assert from "node:assert/strict";
import { audioChain, boxOverlays, lerpExpr, parseProbe, peaks, pictureRedactionArgs, redactionPlan } from "./ffmpeg.ts";

test("parseProbe reports the upright frame size of a rotated video", () => {
  const info = parseProbe(JSON.stringify({
    format: { format_name: "mov,mp4", duration: "12.5", tags: { creation_time: "2026-12-01T13:42:00Z", "com.apple.quicktime.location.ISO6709": "+43.65-079.38/" } },
    streams: [
      { index: 0, codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "30000/1001", side_data_list: [{ rotation: -90 }] },
      { index: 1, codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "48000" },
    ],
  }));
  assert.equal(info.width, 1080);
  assert.equal(info.height, 1920);
  assert.equal(info.rotation, 270);
  assert.equal(info.frame_rate, 29.97);
  assert.equal(info.audio_streams, 1);
  assert.equal(info.duration_seconds, 12.5);
  assert.deepEqual(Object.keys(info.details.tags as object).sort(), ["com.apple.quicktime.location.ISO6709", "creation_time"]);
});

test("parseProbe ignores cover art and handles audio-only files", () => {
  const info = parseProbe(JSON.stringify({ format: { duration: "3" }, streams: [
    { codec_type: "video", codec_name: "mjpeg", width: 500, height: 500, disposition: { attached_pic: 1 } },
    { codec_type: "audio", codec_name: "mp3", channels: 1, sample_rate: "44100" }] }));
  assert.equal(info.has_video, false);
  assert.equal(info.width, null);
  assert.equal(info.audio_codec, "mp3");
});

test("lerpExpr holds before the first and after the last keyframe", () => {
  assert.equal(lerpExpr([{ t: 0, v: 0.5 }]), "0.5");
  assert.equal(lerpExpr([{ t: 1, v: 0.1 }, { t: 3, v: 0.5 }]), "if(lt(t,1),0.1,if(lt(t,3),0.1+(0.4)*(t-1)/2,0.5))");
});

test("boxOverlays splits long tracks into consecutive overlays that cover the whole box time", () => {
  const keyframes = Array.from({ length: 60 }, (_, i) => ({ t: i * 0.5, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }));
  const o = boxOverlays({ id: "b", label: "face", source: "detected", start: 0, end: 40, keyframes }, 1920, 1080);
  assert.ok(o.length >= 3);
  assert.equal(o[0].start, 0);
  assert.equal(o[o.length - 1].end, 40);
  for (let i = 1; i < o.length; i++) assert.equal(o[i].start, o[i - 1].end, "no gap between overlays");
  assert.match(o[0].x, /^floor\(1920\*\(/);
});

test("audioChain silences every range and adds a tone only to tone ranges", () => {
  const lines = audioChain("0:a:0", "a0", [{ start: 1, end: 2, mode: "tone" }, { start: 5, end: 6, mode: "mute" }], 48000, 10, "x0");
  assert.match(lines[0], /volume=volume=0:enable='between\(t,4\.995,6\.005\)\+between\(t,0\.995,2\.005\)'|volume=volume=0:enable='between\(t,0\.995,2\.005\)\+between\(t,4\.995,6\.005\)'/);
  assert.match(lines[1], /^sine=frequency=1000.*not\(between\(t,0\.995,2\.005\)\)/);
  assert.match(lines[2], /amix=inputs=2/);
});

test("redactionPlan maps the boxed video and every audio stream, and strips metadata", () => {
  const plan = redactionPlan({ version: 1, boxes: [{ id: "b", label: "face", source: "manual", start: 0, end: 1, keyframes: [{ t: 0, x: 0, y: 0, w: 0.5, h: 0.5 }] }] },
    { container: "mp4", duration_seconds: 2, width: 640, height: 480, frame_rate: 25, video_codec: "h264", audio_codec: "aac", audio_channels: 2, sample_rate: 48000, audio_streams: 2, has_video: true, rotation: 0, details: {} },
    "in", "graph.txt", "out.mp4");
  assert.deepEqual(plan.args.filter((a, i) => plan.args[i - 1] === "-map"), ["[vout]", "[a0]", "[a1]"]);
  assert.ok(plan.args.includes("-map_metadata"));
  assert.match(plan.graph, /overlay=.*enable='between\(t,0,1\)'/);
  assert.throws(() => redactionPlan({ version: 1, boxes: [{ id: "b", label: "face", source: "manual", start: 0, end: 1, keyframes: [{ t: 0, x: 0, y: 0, w: 0.5, h: 0.5 }] }] },
    { container: null, duration_seconds: 2, width: null, height: null, frame_rate: null, video_codec: null, audio_codec: "aac", audio_channels: 1, sample_rate: 8000, audio_streams: 1, has_video: false, rotation: 0, details: {} }, "in", "g", "o"), /no video stream/);
});

test("pictureRedactionArgs boxes against the decoded size", () => {
  const args = pictureRedactionArgs([{ id: "p", label: "document", source: "manual", page: 1, keyframes: [{ x: 0.25, y: 0.5, w: 0.5, h: 0.1 }] }], "in.png", "out.png", false);
  assert.match(args[args.indexOf("-vf") + 1], /drawbox=x='max\(0,floor\(iw\*0\.25\)-2\)'.*t=fill/);
});

test("peaks reads samples across chunk boundaries", async () => {
  const samples = new Int16Array([0, 16384, -32768, 100]);
  const bytes = new Uint8Array(samples.buffer);
  const out = await peaks([bytes.slice(0, 3), bytes.slice(3)], bytes.length, 2);
  assert.deepEqual(out, [0.5, 1]);
});
