import { handleForm, type Env } from "../_lib/forms";

// POST /api/contact  (pilot and general inquiries)
export const onRequest: PagesFunction<Env> = ({ request, env }) =>
  handleForm(request, env, {
    table: "inquiries",
    fields: [
      { name: "name", max: 200, required: true },
      { name: "email", max: 320, required: true, email: true },
      { name: "organization", max: 200 },
      { name: "phone", max: 50 },
      { name: "message", max: 5000, required: true },
    ],
    subject: (r) => `OpenPinna inquiry from ${r.name}${r.organization ? ` (${r.organization})` : ""}`,
  });
