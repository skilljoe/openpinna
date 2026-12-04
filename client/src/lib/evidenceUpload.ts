// Uploads one evidence file straight to storage.
//   1. Fingerprint: SHA-256 of the whole file, computed in a Web Worker.
//   2. Start: the API records the evidence and its claimed hash (as the signed-in member) and
//      opens a multipart upload at a storage key chosen by the database.
//   3. Parts: up to 4 parts in flight; each part link is valid for 15 minutes and is retried
//      up to 4 times with backoff. Links are fetched in batches as the upload proceeds.
//   4. Complete: the API checks that storage holds every byte, then queues the independent
//      integrity check.
//   5. Verify: the API re-hashes the stored file at once when it is small enough; otherwise the
//      worker does. The file is "verified" only after that server-side hash matches.

export type UploadPhase = "hashing" | "uploading" | "finishing" | "verifying" | "verified" | "mismatch" | "cancelled" | "error";
export type UploadProgress = { phase: UploadPhase; done: number; total: number; message?: string };

type Start = { evidenceId: string; uploadId: string; partSize: number; partCount: number };

export async function sha256OfFile(file: File, onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<string> {
  const worker = new Worker(new URL("./hashWorker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<string>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
      worker.onmessage = (e: MessageEvent) => {
        if (e.data.type === "progress") onProgress(e.data.done, e.data.total);
        else if (e.data.type === "done") resolve(e.data.sha256);
        else reject(new Error(e.data.message || "Could not read the file."));
      };
      worker.onerror = (e) => reject(new Error(e.message || "Could not read the file."));
      worker.postMessage({ file });
    });
  } finally {
    worker.terminate();
  }
}

async function api<T>(token: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/evidence/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The evidence service answered ${res.status}.`);
  return data as T;
}

function putPart(url: string, blob: Blob, onProgress: (loaded: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Storage answered ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("Network error while sending the file."));
    xhr.onabort = () => reject(new DOMException("Cancelled", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(blob);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function uploadEvidence(opts: {
  token: () => Promise<string>;
  caseId: string;
  file: File;
  title?: string;
  capturedAt?: string;
  sourceDevice?: string;
  onProgress: (p: UploadProgress) => void;
  signal?: AbortSignal;
}): Promise<{ evidenceId: string }> {
  const { file, onProgress, signal } = opts;
  onProgress({ phase: "hashing", done: 0, total: file.size });
  const sha256 = await sha256OfFile(file, (done, total) => onProgress({ phase: "hashing", done, total }), signal);

  const start = await api<Start>(await opts.token(), "upload-start", {
    caseId: opts.caseId, title: opts.title || file.name, filename: file.name, mimeType: file.type || "application/octet-stream",
    size: file.size, sha256, capturedAt: opts.capturedAt || (file.lastModified ? new Date(file.lastModified).toISOString() : undefined),
    sourceDevice: opts.sourceDevice,
  }, signal);

  try {
    const sent = new Map<number, number>();
    const report = () => onProgress({ phase: "uploading", done: [...sent.values()].reduce((a, b) => a + b, 0), total: file.size });
    const pending = Array.from({ length: start.partCount }, (_, i) => i + 1);
    const urls = new Map<number, { url: string; at: number }>();

    const urlFor = async (n: number) => {
      const cached = urls.get(n);
      if (cached && Date.now() - cached.at < 10 * 60_000) return cached.url;
      const batch = pending.filter((p) => !urls.has(p) || Date.now() - urls.get(p)!.at >= 10 * 60_000).slice(0, 100);
      if (!batch.includes(n)) batch.unshift(n);
      const { parts } = await api<{ parts: { partNumber: number; url: string }[] }>(await opts.token(), "upload-parts",
        { evidenceId: start.evidenceId, uploadId: start.uploadId, partNumbers: batch.slice(0, 100) }, signal);
      for (const p of parts) urls.set(p.partNumber, { url: p.url, at: Date.now() });
      return urls.get(n)!.url;
    };

    const sendPart = async (n: number) => {
      const blob = file.slice((n - 1) * start.partSize, n * start.partSize);
      for (let attempt = 1; ; attempt++) {
        try {
          await putPart(await urlFor(n), blob, (loaded) => { sent.set(n, loaded); report(); }, signal);
          sent.set(n, blob.size); report();
          return;
        } catch (error) {
          if (signal?.aborted || attempt >= 4) throw error;
          urls.delete(n);
          await sleep(1000 * 2 ** attempt);
        }
      }
    };

    const queue = [...pending];
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) await sendPart(n);
    }));

    onProgress({ phase: "finishing", done: file.size, total: file.size });
    await api(await opts.token(), "upload-complete", { evidenceId: start.evidenceId, uploadId: start.uploadId }, signal);
    onProgress({ phase: "verifying", done: file.size, total: file.size });
  } catch (error) {
    const cancelled = signal?.aborted;
    await api(await opts.token(), "upload-cancel", {
      evidenceId: start.evidenceId, uploadId: start.uploadId,
      reason: cancelled ? "Cancelled by the uploader" : `Upload stopped: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000),
    }).catch(() => undefined);
    onProgress({ phase: cancelled ? "cancelled" : "error", done: 0, total: file.size, message: error instanceof Error ? error.message : String(error) });
    throw error;
  }

  // Ask for the independent check now. Large files, or a busy API, leave it to the worker; the
  // workspace keeps showing "verifying" and refreshes until the result is recorded.
  try {
    const out = await api<{ status: string }>(await opts.token(), "verify", { evidenceId: start.evidenceId });
    if (out.status === "verified" || out.status === "mismatch") onProgress({ phase: out.status, done: file.size, total: file.size });
  } catch {
    // The upload itself succeeded; the worker will still check the file.
  }
  return { evidenceId: start.evidenceId };
}
