import { cancelUpload, serveEvidence } from "../_lib/evidence.js";

// POST /api/evidence/upload-cancel: cancel an unfinished upload.
export function POST(request: Request): Promise<Response> {
  return serveEvidence(request, process.env, cancelUpload);
}
