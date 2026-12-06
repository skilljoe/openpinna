// Browser tests of the review tools: the viewers, the redaction editor and in-browser suggestions,
// in real Chromium against the Vite dev server (client/review-harness.html). Media is generated
// here with ffmpeg and pdf-lib. Run with `pnpm test:ui` (needs ffmpeg and a Playwright Chromium).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { createServer, type ViteDevServer } from "vite";
import { specProblem, type RedactionSpec } from "../../shared/media/spec.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const MEDIA = join(ROOT, "client", "public", "__test-media");
let server: ViteDevServer, browser: Browser, base = "";

before(async () => {
  mkdirSync(MEDIA, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=10", "-f", "lavfi", "-i", "sine=f=440:d=10",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(MEDIA, "clip.mp4")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(MEDIA, "clip.mp4"), "-vn", "-c:a", "aac", join(MEDIA, "tone.m4a")]);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2]) pdf.addPage([612, 792]).drawText(`EXHIBIT PAGE ${n}`, { x: 72, y: 700, size: 24, font });
  writeFileSync(join(MEDIA, "doc.pdf"), await pdf.save());
  // A photograph of several people around a table, already published on the site.
  copyFileSync(join(ROOT, "client", "public", "brand", "openpinna-community.jpg"), join(MEDIA, "people.jpg"));
  server = await createServer({ configFile: join(ROOT, "vite.config.ts"), server: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
  await server.listen();
  const addr = server.httpServer!.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
  rmSync(MEDIA, { recursive: true, force: true });
});

async function open(kind: string, file: string): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("INFO:")) errors.push(m.text()); });
  await page.goto(`${base}/review-harness.html?kind=${kind}&src=/__test-media/${file}&duration=10`);
  await page.getByRole("button", { name: "New redaction" }).click();
  return { page, errors };
}
const spec = (page: Page) => page.evaluate(() => (window as unknown as { spec: () => RedactionSpec }).spec());
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const ov = (await page.locator(".rv-overlay").boundingBox())!;
  await page.mouse.move(ov.x + ov.width * from[0], ov.y + ov.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(ov.x + ov.width * to[0], ov.y + ov.height * to[1], { steps: 5 });
  await page.mouse.up();
  return ov;
}
const seek = (page: Page, t: number) => page.evaluate(async (s) => {
  const v = document.querySelector("video")!;
  await new Promise<void>((r) => { v.addEventListener("seeked", () => r(), { once: true }); v.currentTime = s; });
}, t);

test("video: a drawn box follows keyframes, frames step, audio ranges are marked", async () => {
  const { page, errors } = await open("video", "clip.mp4");
  await page.waitForFunction(() => document.querySelector("video")!.readyState >= 1);
  await drag(page, [0.1, 0.1], [0.3, 0.4]);
  let s = await spec(page);
  assert.equal(s.boxes!.length, 1);
  const [b] = s.boxes!;
  assert.deepEqual([b.start, b.end, b.keyframes.length], [0, 5, 1]);
  assert.ok(Math.abs(b.keyframes[0].x - 0.1) < 0.005 && Math.abs(b.keyframes[0].w - 0.2) < 0.005);

  // At 2 s, drag the box right: that adds a position at 2 s, and halfway (1 s) it is halfway.
  await seek(page, 2);
  const box = (await page.locator(".rv-box").first().boundingBox())!;
  const ov = (await page.locator(".rv-overlay").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + ov.width * 0.4, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  s = await spec(page);
  assert.deepEqual(s.boxes![0].keyframes.map((k) => k.t), [0, 2]);
  await seek(page, 1);
  const mid = (await page.locator(".rv-box").first().boundingBox())!;
  assert.ok(Math.abs((mid.x - ov.x) / ov.width - 0.3) < 0.01, "interpolated halfway at 1 s");

  // One frame forward at 25 frames a second.
  await page.getByRole("button", { name: /Forward one frame/ }).click();
  await page.waitForFunction(() => Math.abs(document.querySelector("video")!.currentTime - 1.04) < 0.002);

  // A tone over 1.04 s to 3.5 s.
  await page.getByRole("button", { name: /Mark start at/ }).click();
  await seek(page, 3.5);
  await page.getByRole("button", { name: /Mark end at/ }).click();
  s = await spec(page);
  assert.equal(s.audio!.length, 1);
  assert.ok(Math.abs(s.audio![0].start - 1.04) < 0.002 && s.audio![0].end === 3.5 && s.audio![0].mode === "tone");
  assert.equal(specProblem(s, "video", "video/mp4"), null);

  // Preview shows boxes solid black; saving is allowed once title and purpose are filled in.
  await page.getByRole("button", { name: "Preview" }).click();
  assert.equal(await page.locator(".rv-box.is-preview").count(), 1);
  await page.getByLabel("Title").fill("Test");
  await page.getByLabel("Purpose").fill("Testing the editor");
  assert.ok(await page.getByRole("button", { name: "Save draft" }).isEnabled());
  assert.deepEqual(errors, []);
  await page.close();
});

test("image: suggestions find faces in a photograph of several people, all valid boxes", async () => {
  const { page, errors } = await open("image", "people.jpg");
  await page.locator("summary", { hasText: "Suggest boxes" }).click();
  await page.getByRole("button", { name: /^Find/ }).click();
  await page.waitForSelector(".login-message", { timeout: 120_000 });
  const s = await spec(page);
  const faces = s.boxes!.filter((b) => b.label === "face");
  assert.ok(faces.length >= 3, `found ${faces.length} faces`);
  assert.ok(s.boxes!.every((b) => b.source === "detected" && b.keyframes.length === 1));
  assert.equal(specProblem(s, "image", "image/jpeg"), null);
  assert.equal(await page.locator(".rv-box.is-detected").count(), s.boxes!.length);
  assert.deepEqual(errors, []);
  await page.close();
});

test("PDF: pages render and a box is drawn on the page being viewed", async () => {
  const { page, errors } = await open("document", "doc.pdf");
  await page.getByText("of 2").waitFor();
  await page.getByRole("button", { name: "Next page" }).click();
  await page.waitForTimeout(500);
  await drag(page, [0.1, 0.2], [0.5, 0.4]);
  const s = await spec(page);
  assert.equal(s.boxes![0].page, 2);
  assert.equal(specProblem(s, "document", "application/pdf"), null);
  // The page was actually drawn: the canvas has dark (text) pixels.
  const ink = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".rv-frame canvas")!;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100) n++;
    return n;
  });
  assert.ok(ink > 100, "page text was rendered");
  assert.deepEqual(errors, []);
  await page.close();
});

test("audio: clicking the waveform seeks, and a range is marked from the play position", async () => {
  const { page, errors } = await open("audio", "tone.m4a");
  await page.waitForFunction(() => document.querySelector("audio")!.readyState >= 1);
  await page.getByRole("button", { name: /Mark start/ }).click();
  const w = (await page.locator(".rv-wave").boundingBox())!;
  await page.mouse.click(w.x + w.width * 0.4, w.y + w.height / 2);
  await page.waitForFunction(() => Math.abs(document.querySelector("audio")!.currentTime - 4) < 0.1);
  await page.getByRole("button", { name: /Mark end/ }).click();
  const s = await spec(page);
  assert.equal(s.boxes, undefined);
  assert.ok(s.audio!.length === 1 && s.audio![0].start === 0 && Math.abs(s.audio![0].end - 4) < 0.1);
  assert.equal(specProblem(s, "audio", "audio/mp4"), null);
  assert.deepEqual(errors, []);
  await page.close();
});
