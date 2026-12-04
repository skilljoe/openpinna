import { accessFile, serveEvidence } from "../_lib/evidence.js";

// POST /api/evidence/access: record a VIEW or DOWNLOAD in the chain of custody, then issue a 5-minute link.
export function POST(request: Request): Promise<Response> {
  return serveEvidence(request, process.env, accessFile);
}
