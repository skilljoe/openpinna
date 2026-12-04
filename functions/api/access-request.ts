import { handleForm, type Env } from "../_lib/forms";

// POST /api/access-request  (requests for an Evidence System account)
export const onRequest: PagesFunction<Env> = ({ request, env }) =>
  handleForm(request, env, {
    table: "access_requests",
    fields: [
      { name: "name", max: 200, required: true },
      { name: "email", max: 320, required: true, email: true },
      { name: "organization", max: 200, required: true },
      { name: "role_title", max: 200 },
      { name: "reason", max: 2000 },
    ],
    subject: (r) => `Evidence System access request: ${r.name}, ${r.organization}`,
  });
