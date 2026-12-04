import { ACCESS_FORM, serveForm } from "./_lib/forms.js";

// POST /api/access-request  (requests for an Evidence System account)
export function POST(request: Request): Promise<Response> {
  return serveForm(request, process.env, ACCESS_FORM);
}
