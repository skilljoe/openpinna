import { completeUpload, serveEvidence } from "../_lib/evidence.js";

// POST /api/evidence/upload-complete: finish an upload once storage holds every part; queues the integrity check.
export function POST(request: Request): Promise<Response> {
  return serveEvidence(request, process.env, completeUpload);
}
