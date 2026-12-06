import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWhisperJson } from "./whisper.ts";

test("parseWhisperJson builds segments with words and confidence, dropping special tokens", () => {
  const out = parseWhisperJson(JSON.stringify({
    result: { language: "fr" },
    transcription: [
      { offsets: { from: 0, to: 2400 }, text: " Les policiers arrivent.", tokens: [
        { text: "[_BEG_]", p: 0.99, offsets: { from: 0, to: 0 } },
        { text: " Les", p: 0.9, offsets: { from: 0, to: 300 } },
        { text: " polic", p: 0.8, offsets: { from: 300, to: 700 } },
        { text: "iers", p: 0.6, offsets: { from: 700, to: 1000 } },
        { text: " arrivent.", p: 0.7, offsets: { from: 1000, to: 2400 } },
        { text: "[_TT_120]", p: 0.5, offsets: { from: 2400, to: 2400 } }] },
      { offsets: { from: 2400, to: 2500 }, text: " ", tokens: [] },
    ],
  }));
  assert.equal(out.language, "fr");
  assert.equal(out.segments.length, 1);
  const s = out.segments[0];
  assert.equal(s.text, "Les policiers arrivent.");
  assert.deepEqual([s.start_ms, s.end_ms], [0, 2400]);
  assert.deepEqual(s.words, [
    { w: "Les", s: 0, e: 300, p: 0.9 },
    { w: "policiers", s: 300, e: 1000, p: 0.6 },
    { w: "arrivent.", s: 1000, e: 2400, p: 0.7 },
  ]);
  assert.equal(s.confidence, 0.75);
});

test("parseWhisperJson refuses output without a transcription list", () => {
  assert.throws(() => parseWhisperJson("{}"), /no transcription/);
});
