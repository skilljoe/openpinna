import { test } from "node:test";
import assert from "node:assert/strict";
import { iou, padRect, simplifyKeyframes, stillBoxes, trackDetections, type DetectionFrame } from "./tracker.ts";
import { boxAt, specProblem } from "./spec.ts";

test("iou of identical, disjoint and half-overlapping boxes", () => {
  const a = { x: 0, y: 0, w: 0.2, h: 0.2 };
  assert.equal(iou(a, a), 1);
  assert.equal(iou(a, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }), 0);
  assert.ok(Math.abs(iou(a, { x: 0.1, y: 0, w: 0.2, h: 0.2 }) - 1 / 3) < 1e-9);
});

test("padRect grows a box and keeps it inside the frame", () => {
  assert.deepEqual(padRect({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, 0.25), { x: 0.35, y: 0.35, w: 0.3, h: 0.3 });
  const edge = padRect({ x: 0.9, y: 0, w: 0.1, h: 0.1 }, 0.5);
  assert.ok(edge.x >= 0 && edge.y === 0 && edge.x + edge.w <= 1 + 1e-9 && edge.y + edge.h <= 1);
});

test("simplifyKeyframes drops points on a straight line and keeps turns", () => {
  const line = [0, 1, 2, 3, 4].map((t) => ({ t, x: 0.1 * t, y: 0.1, w: 0.1, h: 0.1 }));
  assert.deepEqual(simplifyKeyframes(line, 0.001).map((k) => k.t), [0, 4]);
  const turn = [{ t: 0, x: 0, y: 0, w: 0.1, h: 0.1 }, { t: 1, x: 0.5, y: 0, w: 0.1, h: 0.1 }, { t: 2, x: 0, y: 0, w: 0.1, h: 0.1 }];
  assert.deepEqual(simplifyKeyframes(turn, 0.01).map((k) => k.t), [0, 1, 2]);
});

// Two faces walking across the frame in opposite directions, sampled every 0.5 s, plus a
// low-confidence false positive and a screen. The tracker must keep the two faces apart.
function walkers(): DetectionFrame[] {
  const frames: DetectionFrame[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i * 0.5;
    frames.push({ t, detections: [
      { label: "face", score: 0.9, x: 0.05 + 0.05 * i, y: 0.2, w: 0.1, h: 0.12 },
      { label: "face", score: 0.85, x: 0.8 - 0.05 * i, y: 0.5, w: 0.1, h: 0.12 },
      ...(i === 3 ? [{ label: "face" as const, score: 0.2, x: 0.5, y: 0.9, w: 0.05, h: 0.05 }] : []),
      ...(i < 3 ? [{ label: "screen" as const, score: 0.7, x: 0.6, y: 0.05, w: 0.2, h: 0.15 }] : []),
    ] });
  }
  return frames;
}

test("trackDetections follows each subject with its own box", () => {
  const boxes = trackDetections(walkers(), { sampleSeconds: 0.5, duration: 4.2 });
  assert.equal(boxes.length, 3, "two faces and one screen; the weak detection is ignored");
  const faces = boxes.filter((b) => b.label === "face");
  assert.equal(faces.length, 2);
  for (const b of boxes) {
    assert.equal(b.source, "detected");
    assert.equal(specProblem({ version: 1, boxes: [b] }, "video", "video/mp4"), null, `box ${b.id} is a valid specification`);
  }
  // The box keeps covering the moving face at a time between samples.
  const top = faces.find((b) => b.keyframes[0].y < 0.3)!;
  const at = boxAt(top, 1.25)!;
  const face = { x: 0.05 + 0.05 * 2.5, y: 0.2, w: 0.1, h: 0.12 };
  assert.ok(at.x <= face.x && at.y <= face.y && at.x + at.w >= face.x + face.w && at.y + at.h >= face.y + face.h, "covers the face at 1.25 s");
  assert.ok(top.keyframes.length <= 3, "straight-line motion needs few keyframes");
  assert.equal(top.start, 0);
  assert.equal(top.end, 4.2);
  const screen = boxes.find((b) => b.label === "screen")!;
  assert.equal(screen.start, 0);
  assert.equal(screen.end, 1.25, "a box ends half a sample after its last detection");
});

test("trackDetections ends a track after a gap and starts a new one", () => {
  const frames: DetectionFrame[] = [0, 0.5, 3, 3.5].map((t) => ({ t, detections: [{ label: "person", score: 0.8, x: 0.3, y: 0.3, w: 0.2, h: 0.4 }] }));
  const boxes = trackDetections(frames, { sampleSeconds: 0.5, duration: 10, maxGapSeconds: 1 });
  assert.equal(boxes.length, 2);
  assert.deepEqual(boxes.map((b) => [b.start, b.end]), [[0, 0.75], [2.75, 3.75]]);
  assert.notEqual(boxes[0].id, boxes[1].id);
});

test("stillBoxes makes one padded box per confident detection, on a page when given", () => {
  const boxes = stillBoxes([{ label: "face", score: 0.9, x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, { label: "face", score: 0.1, x: 0, y: 0, w: 0.1, h: 0.1 }], { page: 2 });
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].page, 2);
  assert.equal(specProblem({ version: 1, boxes }, "document", "application/pdf"), null);
  assert.equal(specProblem({ version: 1, boxes: stillBoxes([{ label: "screen", score: 0.9, x: 0.1, y: 0.1, w: 0.2, h: 0.2 }]) }, "image", "image/png"), null);
});
