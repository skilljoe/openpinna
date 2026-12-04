# Moving OpenPinna to openpinna.com on Cloudflare + Supabase

This is the full plan for applying the December 2026 site audit. Nothing in it removes a feature: every fix builds the real version.

## What is in this branch

| Area | Files | Status |
| --- | --- | --- |
| Evidence System database: invite-only accounts, MFA, roles, organization isolation, hash-chained chain of custody, audit log | `supabase/migrations/`, `supabase/tests/` | Written and tested against Postgres 16 (`supabase/tests/run_local.sh`) |
| Contact and access-request backend: Turnstile captcha, honeypot, Supabase storage, email notification | `functions/` | Written and tested (`node --test --experimental-strip-types functions/_lib/forms.test.ts`) |
| Security headers, redirects, robots, sitemap, real 404 page | `public/` | Written |
| Balanced site copy | [Site copy v2 doc](https://claude.ai/artifact/NNx5ft9YmoHft9WQqft5dT) | Draft for review |
| 8 insight cards, 6 Journal articles | `content/insights.json`, `content/journal/` | Written, every fact sourced |
| Privacy, Terms, Security pages | `content/legal/` | Written; Privacy and Terms need legal review |
| Per-page titles, descriptions, Organization JSON-LD | `content/seo.json` | Written |
| Atlas sourcing ledger and rules | `data/atlas-sources.csv`, `data/METHODOLOGY.md` | 3 figures verified, the rest tracked |

## Blockers (owner: Joey)

1. **openpinna.com is on registrar hold.** RDAP shows status `client hold` at Amazon Registrar, so the domain does not resolve. In AWS: Route 53 → Registered domains → openpinna.com → resend the registrant email verification (or fix billing). DNS is already on Cloudflare (`alina` / `jeff`.ns.cloudflare.com).
2. **Site source code.** The live site is built in Manus. Export or sync it into this repository so the app changes below can be made.
3. **Supabase project.** The free plan's two-project limit is reached. Upgrade the organization or free a slot, then create project `openpinna` in `ca-central-1`.

## Step 1: Supabase

1. Create project `openpinna` in **ca-central-1**.
2. Apply `supabase/migrations/20261204000000_evidence_system_auth.sql`. Run the advisors and fix anything they report.
3. Auth settings:
   - Turn **off** "Allow new users to sign up". Accounts are created by invitation (Dashboard → Authentication → Users → Invite, or `auth.admin.inviteUserByEmail` from an admin-only function).
   - Turn **on** TOTP multi-factor authentication. Evidence tables require an `aal2` session.
   - Set the JWT expiry to 15 minutes or less. Keep refresh-token rotation on.
   - Site URL `https://openpinna.com`; redirect URL `https://openpinna.com/evidence/*`.
   - Use custom SMTP (the company mailbox domain) for invite and reset emails.
4. Create the first organization and admin membership with SQL, since only admins can manage memberships.
5. Record the project ref and keys. The **publishable** key goes in the front end. The **secret** key goes only into Cloudflare as `SUPABASE_SECRET_KEY`.

## Step 2: Front-end changes (once the Manus code is in this repo)

1. **Evidence System sign-in.** Remove the hard-coded email, password and static token from `EvidencePortal.tsx` and its API helper. Replace them with `supabase.auth.signInWithPassword`, then `supabase.auth.mfa.challenge` / `verify` (enrol TOTP on first sign-in). Read evidence and custody events through supabase-js so RLS enforces access. Add "Forgot password". Point "Request access" to a form that posts to `/api/access-request`.
2. **Contact form.** Replace the FormSubmit action with a `fetch('/api/contact')` POST. Add the Turnstile widget and a hidden `website` honeypot field. Show an inline success state with next steps and link to `/thanks`. Remove the sentence naming the destination inbox.
3. **Contact details.** Replace the personal Gmail address everywhere with `hello@openpinna.com` (support: `support@openpinna.com`).
4. **Copy.** Apply Site copy v2: hero, footer mission line, Atlas framing, insight cards from `content/insights.json`.
5. **Atlas data.** Load figures from a data file generated from `data/atlas-sources.csv` using the display rules in `data/METHODOLOGY.md`. Label Canadian cities by name.
6. **Calculator units.** Add an "M" suffix inside each dollar input on /data, or accept full dollar amounts and format them.
7. **Journal.** Add `/journal` and `/journal/<slug>` routes that render `content/journal/*.md`. Point each "Propose a conversation" card to its article.
8. **Legal pages.** Add `/privacy`, `/terms`, `/security` from `content/legal/`, linked in the footer and beside each form.
9. **Shared layout.** One header and footer on every route, including /about, /data and /evidence. Close the mobile menu on Escape. Add a skip-to-content link. Make tap targets at least 24 px tall.
10. **Film.** Embed the Vimeo player in a dialog instead of linking out.
11. **Meta.** Set each route's title, description and canonical from `content/seo.json`. Use absolute `og:image` URLs. Remove `meta keywords`. Add the Organization JSON-LD to the home page. Use the OpenPinna mark as the favicon and apple-touch-icon.
12. **Production build.** Disable the dev plugin that adds `data-loc` attributes. Prerender every route to static HTML at build time (for example with `vite-react-ssg`) so crawlers and link previews see content. Serve images as WebP/AVIF at 1x and 2x and lazy-load images below the fold.
13. **Analytics.** Replace Manus Umami with Cloudflare Web Analytics (no cookies), and track the contact-success state as a conversion.

## Step 3: Cloudflare Pages

1. Create a Pages project from this repository. Build command and output directory come from the exported app.
2. Environment variables (Production): `TURNSTILE_SECRET_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `NOTIFY_TO=hello@openpinna.com`, `NOTIFY_FROM=OpenPinna <forms@openpinna.com>`.
3. Replace `SUPABASE_REF` in `public/_headers` with the real project ref.
4. Create a Turnstile widget for `openpinna.com` and put its site key in the front end.
5. Add custom domains `openpinna.com` and `www.openpinna.com`. Redirect `www` to the apex.

## Step 4: Email

1. Set up mailboxes on openpinna.com (Google Workspace or Fastmail): `hello@`, `support@`, `privacy@`, `security@`.
2. Add their MX, SPF, DKIM and DMARC records in the Cloudflare zone.
3. Verify `openpinna.com` in Resend for `forms@openpinna.com`.

## Step 5: Make openpinna.ca redirect to openpinna.com

openpinna.ca DNS is at IONOS today (`www` points to Manus).

1. Add openpinna.ca as a zone in the same Cloudflare account and switch its nameservers at IONOS. Copy the existing IONOS MX records first so .ca email keeps working.
2. Add proxied DNS records for `openpinna.ca` and `www.openpinna.ca`.
3. Create a Bulk Redirect: `openpinna.ca` and `www.openpinna.ca` → `https://openpinna.com`, status **301**, preserving path and query string.
4. Remove the custom domain from Manus once the redirect is verified.

## Step 6: Verify every fix

Run each check against production and record the result in the PR.

- [ ] `curl -sI https://openpinna.ca/about` returns `301` with `location: https://openpinna.com/about`
- [ ] `curl -sI https://openpinna.com/does-not-exist` returns `404` and the 404 page
- [ ] Response headers include CSP, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, HSTS
- [ ] View-source on `/`, `/about`, `/data` shows prerendered content and each page's own title and canonical (`https://openpinna.com/...`)
- [ ] `og:image` loads at its absolute URL; LinkedIn Post Inspector shows the preview
- [ ] The production JS bundle contains no `data-loc`, no email-password pair and no static token
- [ ] Evidence System: a non-invited email cannot sign up; an invited user without MFA cannot read evidence; with MFA they see only their organization's records; custody history cannot be edited
- [ ] Contact form: a submission without Turnstile is rejected; a valid one is stored in `inquiries`, emailed to hello@, and shows the success state on openpinna.com
- [ ] No page shows the personal Gmail address
- [ ] Every atlas figure links to its primary source, and Canadian cities are labelled by name
- [ ] `/privacy`, `/terms`, `/security` and all 6 Journal articles load and are linked
- [ ] The mobile menu closes on Escape; a skip link is present; Lighthouse accessibility score is 95 or higher
