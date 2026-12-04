import { CONTACT_FORM, serveForm } from "./_lib/forms.js";

// POST /api/contact  (pilot and general inquiries)
export function POST(request: Request): Promise<Response> {
  return serveForm(request, process.env, CONTACT_FORM);
}
