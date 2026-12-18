// Run with: node --test --experimental-strip-types api/_lib/forms.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleForm, type Env } from "./forms.ts";

const env: Env = {
  TURNSTILE_SECRET_KEY: "ts",
  SUPABASE_URL: "https://ref.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  RESEND_API_KEY: "re_test",
  NOTIFY_TO: "hello@openpinna.ca",
  NOTIFY_FROM: "OpenPinna <forms@openpinna.ca>",
};
const opts = {
  table: "inquiries",
  fields: [
    { name: "name", max: 200, required: true },
    { name: "email", max: 320, required: true, email: true },
    { name: "message", max: 5000, required: true },
  ],
  subject: (r: Record<string, string | null>) => `Inquiry from ${r.name}`,
};

function fakeFetch(turnstileOk = true, dbOk = true, mailOk = true, dbThrows = false) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("turnstile")) return new Response(JSON.stringify({ success: turnstileOk }));
    if (String(url).includes("supabase")) {
      if (dbThrows) throw new TypeError("fetch failed");
      return new Response(null, { status: dbOk ? 201 : 500 });
    }
    return new Response("{}", { status: mailOk ? 200 : 500 });
  };
  return { f: f as typeof fetch, calls };
}
const req = (body: unknown) =>
  new Request("https://openpinna.ca/api/contact", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: JSON.stringify(body),
  });
const good = { name: "Ada", email: "ada@city.gov", message: "Pilot?", "cf-turnstile-response": "tok" };

test("valid submission is verified, emailed, then stored", async () => {
  const { f, calls } = fakeFetch();
  const res = await handleForm(req(good), env, opts, f);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.map((c) => new URL(c.url).hostname), ["challenges.cloudflare.com", "api.resend.com", "ref.supabase.co"]);
  const stored = JSON.parse(String(calls[2].init.body));
  assert.equal(stored.email, "ada@city.gov");
  assert.match(stored.source_ip_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(stored.source_ip_hash, "203.0.113.9");
  assert.equal((calls[2].init.headers as Record<string, string>).apikey, "sb_secret_test");
  const mail = JSON.parse(String(calls[1].init.body));
  assert.equal(mail.reply_to, "ada@city.gov");
  assert.ok(!mail.html.includes("source_ip_hash"));
});

test("failed captcha is rejected and nothing is stored", async () => {
  const { f, calls } = fakeFetch(false);
  const res = await handleForm(req(good), env, opts, f);
  assert.equal(res.status, 403);
  assert.equal(calls.length, 1);
});

test("missing captcha token is rejected before any network call", async () => {
  const { f, calls } = fakeFetch();
  const { ["cf-turnstile-response"]: _, ...noToken } = good;
  const res = await handleForm(req(noToken), env, opts, f);
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test("honeypot submissions are silently dropped", async () => {
  const { f, calls } = fakeFetch();
  const res = await handleForm(req({ ...good, website: "spam.example" }), env, opts, f);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 0);
});

test("invalid email and missing fields are rejected", async () => {
  const { f } = fakeFetch();
  assert.equal((await handleForm(req({ ...good, email: "nope" }), env, opts, f)).status, 400);
  assert.equal((await handleForm(req({ ...good, message: "  " }), env, opts, f)).status, 400);
  assert.equal((await handleForm(req({ ...good, name: "x".repeat(201) }), env, opts, f)).status, 400);
});

test("database failure still emails the lead and succeeds", async () => {
  const { f, calls } = fakeFetch(true, false);
  const res = await handleForm(req(good), env, opts, f);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, emailed: true, saved: false });
  assert.equal(new URL(calls[1].url).hostname, "api.resend.com");
});

test("unreachable database (paused project) still emails the lead", async () => {
  const { f } = fakeFetch(true, true, true, true);
  const res = await handleForm(req(good), env, opts, f);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, emailed: true, saved: false });
});

test("email failure still stores the lead and succeeds", async () => {
  const { f } = fakeFetch(true, true, false);
  const res = await handleForm(req(good), env, opts, f);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, emailed: false, saved: true });
});

test("email and database both failing returns 502 with a direct address", async () => {
  const { f } = fakeFetch(true, false, false);
  const res = await handleForm(req(good), env, opts, f);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /hello@openpinna\.ca/);
});

test("HTML in fields is escaped in the notification email", async () => {
  const { f, calls } = fakeFetch();
  await handleForm(req({ ...good, message: "<script>x</script>" }), env, opts, f);
  const mail = JSON.parse(String(calls[1].init.body));
  assert.ok(mail.html.includes("&lt;script&gt;"));
  assert.ok(!mail.html.includes("<script>"));
});

test("GET is not allowed", async () => {
  const res = await handleForm(new Request("https://openpinna.ca/api/contact"), env, opts);
  assert.equal(res.status, 405);
});
