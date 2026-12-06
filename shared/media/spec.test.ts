import { test } from "node:test";
import assert from "node:assert/strict";
import { boxAt, mergeRanges, specProblem, specSha256, type RedactionSpec } from "./spec.ts";
import { canonicalJson, sha256Hex } from "../custody.ts";

const videoBox = { id: "b1", label: "face", source: "manual", start: 0, end: 4, keyframes: [{ t: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { t: 2, x: 0.5, y: 0.5, w: 0.3, h: 0.3 }] } as const;

test("specProblem accepts valid specifications for each kind", () => {
  assert.equal(specProblem({ version: 1, boxes: [videoBox], audio: [{ start: 1, end: 2, mode: "tone" }] }, "video", "video/mp4"), null);
  assert.equal(specProblem({ version: 1, audio: [{ start: 0, end: 1, mode: "mute" }] }, "audio", "audio/wav"), null);
  assert.equal(specProblem({ version: 1, boxes: [{ id: "i", label: "plate", source: "manual", keyframes: [{ x: 0, y: 0, w: 1, h: 1 }] }] }, "image", "image/jpeg"), null);
  assert.equal(specProblem({ version: 1, boxes: [{ id: "p", label: "document", source: "manual", page: 3, keyframes: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.1 }] }] }, "document", "application/pdf"), null);
});

test("specProblem refuses the same things the database refuses", () => {
  const cases: [unknown, string, string | null, RegExp][] = [
    [{ version: 2 }, "video", null, /version must be 1/],
    [{ version: 1 }, "video", null, /removes nothing/],
    [{ version: 1, audio: [], script: 1 }, "video", null, /unknown field "script"/],
    [{ version: 1, boxes: [{ ...videoBox, keyframes: [{ t: 0, x: 0.9, y: 0, w: 0.2, h: 0.1 }] }] }, "video", null, /inside the frame/],
    [{ version: 1, boxes: [{ ...videoBox, keyframes: [{ t: 1, x: 0, y: 0, w: 0.1, h: 0.1 }, { t: 1, x: 0, y: 0, w: 0.1, h: 0.1 }] }] }, "video", null, /must increase/],
    [{ version: 1, boxes: [{ ...videoBox, keyframes: [{ t: 5, x: 0, y: 0, w: 0.1, h: 0.1 }] }] }, "video", null, /between the box start and end/],
    [{ version: 1, boxes: [videoBox] }, "audio", null, /audio files cannot have boxes/],
    [{ version: 1, audio: [{ start: 0, end: 1, mode: "mute" }] }, "image", null, /only video and audio/],
    [{ version: 1, boxes: [{ id: "p", label: "document", source: "manual", keyframes: [{ x: 0, y: 0, w: 1, h: 1 }] }] }, "document", "application/pdf", /page must be/],
    [{ version: 1, boxes: [{ id: "p", label: "document", source: "manual", page: 1, keyframes: [{ x: 0, y: 0, w: 1, h: 1 }] }] }, "document", "application/msword", /only PDF/],
    [{ version: 1, audio: [{ start: 2, end: 1, mode: "mute" }] }, "audio", null, /end after start/],
    [{ version: 1, audio: [{ start: 0, end: 1, mode: "bleep" }] }, "audio", null, /mute or tone/],
    [{ version: 1, boxes: [{ ...videoBox, label: "car" }] }, "video", null, /label must be/],
  ];
  for (const [spec, kind, mime, re] of cases) assert.match(String(specProblem(spec, kind as never, mime)), re, JSON.stringify(spec));
});

test("boxAt interpolates between keyframes and hides the box outside its time", () => {
  const mid = boxAt(videoBox as never, 1)!;
  for (const [k, v] of Object.entries({ x: 0.3, y: 0.3, w: 0.25, h: 0.25 })) assert.ok(Math.abs(mid[k as "x"] - v) < 1e-12, k);
  assert.deepEqual(boxAt(videoBox as never, 3), { x: 0.5, y: 0.5, w: 0.3, h: 0.3 });
  assert.equal(boxAt(videoBox as never, 4.01), null);
});

test("mergeRanges joins overlapping ranges of the same mode", () => {
  assert.deepEqual(mergeRanges([{ start: 3, end: 5, mode: "mute" }, { start: 1, end: 3, mode: "mute" }, { start: 2, end: 4, mode: "tone" }]),
    [{ start: 1, end: 5, mode: "mute" }, { start: 2, end: 4, mode: "tone" }]);
});

test("specSha256 is the SHA-256 of the canonical JSON, whatever the key order", async () => {
  const a: RedactionSpec = { version: 1, audio: [{ start: 1, end: 2, mode: "mute" }] };
  const b = JSON.parse('{"audio":[{"mode":"mute","end":2,"start":1}],"version":1}');
  assert.equal(await specSha256(a), await specSha256(b));
  assert.equal(await specSha256(a), await sha256Hex(canonicalJson(a)));
  assert.equal(canonicalJson(b), '{"audio":[{"end":2,"mode":"mute","start":1}],"version":1}');
});
