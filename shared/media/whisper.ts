// Reads the full JSON output of the whisper.cpp command-line tool (whisper-cli -ojf) into transcript
// segments with word timings and confidence.
//
// whisper.cpp reports each segment's offsets in milliseconds and, with -ojf, each token's offsets and
// probability (p). Special tokens ([_BEG_], [_TT_150], ...) are dropped. Tokens that begin with a
// space start a new word; a word's confidence is the lowest probability among its tokens, and a
// segment's confidence is the mean over its tokens.

export type Word = { w: string; s: number; e: number; p: number };
export type Segment = { start_ms: number; end_ms: number; text: string; confidence: number | null; words: Word[] | null };
export type WhisperResult = { language: string | null; segments: Segment[] };

type Token = { text?: string; p?: number; offsets?: { from?: number; to?: number } };
type RawSegment = { text?: string; offsets?: { from?: number; to?: number }; tokens?: Token[] };

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const isSpecial = (t: string) => /^\[_[A-Z]+_?\d*\]$/.test(t.trim()) || /^<\|.*\|>$/.test(t.trim());

export function parseWhisperJson(json: string): WhisperResult {
  const data = JSON.parse(json) as { result?: { language?: string }; transcription?: RawSegment[] };
  if (!Array.isArray(data.transcription)) throw new Error("whisper.cpp output has no transcription list");
  const segments: Segment[] = [];
  for (const raw of data.transcription) {
    const text = (raw.text ?? "").replace(/\s+/g, " ").trim();
    const from = Math.max(0, Math.round(Number(raw.offsets?.from ?? 0)));
    const to = Math.max(from, Math.round(Number(raw.offsets?.to ?? from)));
    if (!text || isSpecial(text)) continue;
    const tokens = (raw.tokens ?? []).filter((t) => typeof t.text === "string" && t.text !== "" && !isSpecial(t.text));
    const words: Word[] = [];
    for (const t of tokens) {
      const p = typeof t.p === "number" && Number.isFinite(t.p) ? Math.min(1, Math.max(0, t.p)) : 0;
      const s = Math.round(Number(t.offsets?.from ?? from)), e = Math.round(Number(t.offsets?.to ?? s));
      const startsWord = /^\s/.test(t.text!) || words.length === 0;
      const piece = t.text!.replace(/\s+/g, " ");
      if (startsWord) words.push({ w: piece.trim(), s, e: Math.max(s, e), p });
      else {
        const last = words[words.length - 1];
        last.w += piece;
        last.e = Math.max(last.e, e);
        last.p = Math.min(last.p, p);
      }
    }
    const cleaned = words.filter((w) => w.w !== "").map((w) => ({ ...w, p: round3(w.p) }));
    const ps = tokens.map((t) => (typeof t.p === "number" && Number.isFinite(t.p) ? Math.min(1, Math.max(0, t.p)) : null)).filter((p): p is number => p !== null);
    segments.push({
      start_ms: from,
      end_ms: to,
      text: text.slice(0, 5000),
      confidence: ps.length ? round3(ps.reduce((a, b) => a + b, 0) / ps.length) : null,
      words: cleaned.length ? cleaned.slice(0, 1000) : null,
    });
  }
  const language = typeof data.result?.language === "string" ? data.result.language : null;
  return { language, segments };
}

// whisper-cli arguments. language is en, fr or auto. Output goes to <outBase>.json.
export function whisperArgs(model: string, wav: string, outBase: string, language: "en" | "fr" | "auto", threads: number): string[] {
  return ["-m", model, "-f", wav, "-l", language, "-t", String(Math.max(1, threads)), "-ojf", "-of", outBase, "-np"];
}
