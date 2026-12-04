import { signParts, serveEvidence } from "../_lib/evidence.js";

// POST /api/evidence/upload-parts: sign up to 100 part-upload links for an open upload.
export function POST(request: Request): Promise<Response> {
  return serveEvidence(request, process.env, signParts);
}
