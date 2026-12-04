// Web Worker: computes a file's SHA-256 in 8 MiB slices, so a multi-gigabyte body-camera file
// can be fingerprinted without freezing the page or loading it all into memory.
import { createSHA256 } from "hash-wasm";

const SLICE = 8 * 1024 * 1024;

self.onmessage = async (event: MessageEvent<{ file: File }>) => {
  const { file } = event.data;
  try {
    const hasher = await createSHA256();
    hasher.init();
    for (let offset = 0; offset < file.size; offset += SLICE) {
      const chunk = new Uint8Array(await file.slice(offset, offset + SLICE).arrayBuffer());
      hasher.update(chunk);
      self.postMessage({ type: "progress", done: Math.min(offset + SLICE, file.size), total: file.size });
    }
    self.postMessage({ type: "done", sha256: hasher.digest("hex") });
  } catch (error) {
    self.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
