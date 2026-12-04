import { startUpload, serveEvidence } from "../_lib/evidence.js";

// POST /api/evidence/upload-start: start a direct-to-storage upload (creates the evidence record and its first custody event).
export function POST(request: Request): Promise<Response> {
  return serveEvidence(request, process.env, startUpload);
}
