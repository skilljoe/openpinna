// Shared server-side handling for public forms (contact and access requests).
// Runs as a Vercel Function (api/contact.ts, api/access-request.ts) using the
// standard Request/Response API. Secrets live in Vercel environment variables
// and never reach the browser. Files under api/_lib are not deployed as routes.

export interface Env {
  TURNSTILE_SECRET_KEY: string;
  SUPABASE_URL: string; // https://<ref>.supabase.co
  SUPABASE_SECRET_KEY: string; // sb_secret_... (server only)
  RESEND_API_KEY: string;
  NOTIFY_TO: string; // e.g. hello@openpinna.ca
  NOTIFY_FROM: string; // e.g. OpenPinna <forms@openpinna.ca>
}

const ENV_KEYS = ["TURNSTILE_SECRET_KEY", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "RESEND_API_KEY", "NOTIFY_TO", "NOTIFY_FROM"] as const;

// Reads the server configuration. A missing value is a deployment mistake, so it
// fails loudly in the logs and politely for the visitor.
export function readEnv(source: Record<string, string | undefined>): Env {
  const missing = ENV_KEYS.filter((k) => !source[k]);
  if (missing.length) throw new FormError(503, "This form is not available yet. Please email hello@openpinna.ca.", `Missing environment variables: ${missing.join(", ")}`);
  return Object.fromEntries(ENV_KEYS.map((k) => [k, source[k]!])) as unknown as Env;
}

// Visitor IP for the Turnstile check and the hashed abuse signal.
// Vercel sets x-real-ip; x-forwarded-for and CF-Connecting-IP cover other proxies.
export function clientIp(request: Request): string | null {
  const h = request.headers;
  return h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("cf-connecting-ip") || null;
}

export type Field = { name: string; max: number; required?: boolean; email?: boolean };

export class FormError extends Error {
  status: number;
  detail?: string;
  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function clean(input: Record<string, unknown>, fields: Field[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const f of fields) {
    const raw = input[f.name];
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) {
      if (f.required) throw new FormError(400, `Please fill in ${f.name.replace("_", " ")}.`);
      out[f.name] = null;
      continue;
    }
    if (v.length > f.max) throw new FormError(400, `${f.name} is too long (max ${f.max} characters).`);
    if (f.email && !EMAIL_RE.test(v)) throw new FormError(400, "Please enter a valid email address.");
    out[f.name] = v;
  }
  return out;
}

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) return (await request.json()) as Record<string, unknown>;
  if (type.includes("form")) return Object.fromEntries((await request.formData()).entries());
  throw new FormError(415, "Unsupported content type.");
}

export async function verifyTurnstile(env: Env, token: unknown, ip: string | null, fetcher = fetch) {
  if (typeof token !== "string" || !token) throw new FormError(400, "Please complete the verification check.");
  const body = new FormData();
  body.append("secret", env.TURNSTILE_SECRET_KEY);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  const res = await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const data = (await res.json()) as { success?: boolean };
  if (!data.success) throw new FormError(403, "Verification failed. Please try again.");
}

export async function hashIp(ip: string | null): Promise<string | null> {
  if (!ip) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`openpinna:${ip}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Saves a submission. Returns false instead of throwing, so a database outage
// (for example a paused project) never stops the email from going out.
export async function insertRow(env: Env, table: string, row: Record<string, unknown>, fetcher = fetch) {
  let res: Response;
  try {
    res = await fetcher(`${env.SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SECRET_KEY,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(row),
    });
  } catch (e) {
    console.error("Form storage request failed", e);
    return false;
  }
  if (!res.ok) console.error(`Form storage failed: ${table} returned ${res.status}`);
  return res.ok;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function notify(env: Env, subject: string, row: Record<string, unknown>, replyTo: string, fetcher = fetch) {
  const lines = Object.entries(row)
    .filter(([k, v]) => v && k !== "source_ip_hash")
    .map(([k, v]) => `<tr><th align="left">${esc(k)}</th><td>${esc(String(v))}</td></tr>`)
    .join("");
  let res: Response;
  try {
    res = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.NOTIFY_FROM,
      to: [env.NOTIFY_TO],
      reply_to: replyTo,
      subject,
      html: `<table cellpadding="6">${lines}</table>`,
    }),
    });
  } catch (e) {
    console.error("Form notification request failed", e);
    return false;
  }
  if (!res.ok) console.error(`Form notification failed: Resend returned ${res.status}`);
  return res.ok;
}

export function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

type FormSpec = { table: string; fields: Field[]; subject: (row: Record<string, string | null>) => string };

export const CONTACT_FORM: FormSpec = {
  table: "inquiries",
  fields: [
    { name: "name", max: 200, required: true },
    { name: "email", max: 320, required: true, email: true },
    { name: "organization", max: 200 },
    { name: "phone", max: 50 },
    { name: "message", max: 5000, required: true },
  ],
  subject: (r) => `OpenPinna inquiry from ${r.name}${r.organization ? ` (${r.organization})` : ""}`,
};

export const ACCESS_FORM: FormSpec = {
  table: "access_requests",
  fields: [
    { name: "name", max: 200, required: true },
    { name: "email", max: 320, required: true, email: true },
    { name: "organization", max: 200, required: true },
    { name: "role_title", max: 200 },
    { name: "reason", max: 2000 },
  ],
  subject: (r) => `Evidence System access request: ${r.name}, ${r.organization}`,
};

// Entry point for a deployed route: reads configuration, then handles the form.
export async function serveForm(request: Request, source: Record<string, string | undefined>, spec: FormSpec, fetcher = fetch): Promise<Response> {
  let env: Env;
  try {
    env = readEnv(source);
  } catch (e) {
    const err = e as FormError;
    console.error(err.detail);
    return json(err.status, { error: err.message });
  }
  return handleForm(request, env, spec, fetcher);
}

export async function handleForm(
  request: Request,
  env: Env,
  opts: FormSpec,
  fetcher = fetch,
): Promise<Response> {
  if (request.method !== "POST") return json(405, { error: "Method not allowed." });
  try {
    const body = await readBody(request);
    // Honeypot: real people never fill the hidden "website" field.
    if (typeof body.website === "string" && body.website.trim()) return json(200, { ok: true });
    const ip = clientIp(request);
    await verifyTurnstile(env, body["cf-turnstile-response"], ip, fetcher);
    const row: Record<string, unknown> = clean(body, opts.fields);
    if (opts.table === "inquiries") row.source_ip_hash = await hashIp(ip);
    // Email first, then save: the team still gets the lead if the database is
    // down, and the database still keeps it if email is down. Only when both
    // fail does the visitor see an error, with a direct address to write to.
    const emailed = await notify(env, opts.subject(row as Record<string, string | null>), row, String(row.email), fetcher);
    const saved = await insertRow(env, opts.table, row, fetcher);
    if (!emailed && !saved) throw new FormError(502, "We could not send your message right now. Please email hello@openpinna.ca.");
    return json(200, { ok: true, emailed, saved });
  } catch (e) {
    if (e instanceof FormError) return json(e.status, { error: e.message });
    console.error(e);
    return json(500, { error: "Something went wrong. Please try again." });
  }
}
