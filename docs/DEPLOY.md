# Moving OpenPinna to openpinna.ca on Vercel + Supabase

This is the full plan for applying the December 2026 site audit. Nothing in it removes a feature: every fix builds the real version.

## What is in this branch

| Area | Files | Status |
| --- | --- | --- |
| Evidence System database: invite-only accounts, MFA, roles, organization isolation, hash-chained chain of custody, audit log | `supabase/migrations/`, `supabase/tests/` | Written and tested against Postgres 16 (`supabase/tests/run_local.sh`) |
| Contact and access-request backend: Turnstile captcha, honeypot, Supabase storage, email notification | `api/` (Vercel Functions) | Written and tested (`pnpm test`) |
| Security headers, redirects (www.openpinna.ca → openpinna.ca), robots, sitemap, real 404 page | `vercel.json`, `client/public/` | Written |
| Balanced site copy | [Site copy v2 doc](https://claude.ai/artifact/NNx5ft9YmoHft9WQqft5dT) | Draft for review |
| 8 insight cards, 6 Journal articles | `content/insights.json`, `content/journal/` | Written, every fact sourced |
| Privacy, Terms, Security pages | `content/legal/` | Final: legal review approved Dec 5, 2026 |
| Per-page titles, descriptions, Organization JSON-LD | `content/seo.json` | Written |
| Atlas sourcing ledger and rules | `data/atlas-sources.csv`, `data/METHODOLOGY.md` | Official records, reported figures and labelled OpenPinna estimates; checked by `atlas.test.ts` |

## Blockers (owner: Joey)

1. ~~**Point openpinna.ca at Vercel.**~~ Done on Dec 4, 2026; see Step 5.
2. ~~Duplicate Vercel projects.~~ Both removed on Dec 4, 2026. **Keep exactly one Vercel project for this repository: `openpinna`, at the repository root.** Any other project imported from this repo fails on every push and puts a red check on every pull request:
   - `backend` (Root Directory `backend`, the FastAPI prototype) was deleted on Dec 4, 2026.
   - `integrity-worker` (Root Directory `services/integrity-worker`) was created and deleted on Dec 4, 2026. `.vercelignore` removes `services/` from every Vercel build on purpose, so that project ends up building the website and fails with "No Output Directory named public". The integrity worker is an always-on process with no web server, and its Dockerfile builds from the repository root, so it runs on a container host instead; see "Production" in [EVIDENCE_SYSTEM.md](EVIDENCE_SYSTEM.md).
3. ~~**Supabase project.**~~ Project `openpinna` exists in `ca-central-1`; its migrations and settings are in [EVIDENCE_SYSTEM.md](EVIDENCE_SYSTEM.md).

## Step 1: Supabase

The Evidence System's cases, file storage, integrity check and environment variables are covered in [EVIDENCE_SYSTEM.md](EVIDENCE_SYSTEM.md). Apply every file in `supabase/migrations/` in order.

1. Create project `openpinna` in **ca-central-1**.
2. Apply every migration in `supabase/migrations/`, in order. Run the advisors and fix anything they report.
3. Auth settings:
   - Turn **off** "Allow new users to sign up". Accounts are created by invitation (Dashboard → Authentication → Users → Invite, or `auth.admin.inviteUserByEmail` from an admin-only function).
   - Turn **on** TOTP multi-factor authentication. Evidence tables require an `aal2` session.
   - Set the JWT expiry to 15 minutes or less. Keep refresh-token rotation on.
   - Site URL `https://openpinna.ca`; redirect URL `https://openpinna.ca/evidence/*`.
   - Use custom SMTP (the company mailbox domain) for invite and reset emails.
4. Create the first organization and admin membership with SQL, since only admins can manage memberships.
5. Record the project ref and keys. The **publishable** key goes in the front end. The **secret** key goes only into Vercel as `SUPABASE_SECRET_KEY` (server-side, never `VITE_`).

## Step 2: Front-end changes

1. **Evidence System sign-in.** Done: Supabase Auth with a required authenticator code, request-access and password-reset pages, and a workspace that verifies custody hashes in the browser. The preview password is gone.
2. **Contact form.** Done: posts to `/api/contact` with Turnstile, a honeypot and an inline success state.
3. **Contact details.** Done: company addresses everywhere.
4. **Copy.** Done: approved hero, sections, footer line and insight cards.
5. **Atlas data.** Done: `client/src/data/atlas.json`, checked against the ledger by `client/src/lib/atlas.test.ts`.
6. **Calculator units.** Done.
7. **Journal.** Done: `/journal` and six essays.
8. **Legal pages.** Done: `/privacy`, `/terms`, `/security`. Legal review approved Privacy and Terms on Dec 5, 2026, so they no longer show the draft note. A page shows it again if its front matter gets `status: draft...` or `draft: true`.
9. **Shared layout.** Done on public pages: shared header and footer, skip link, Escape closes the menu. The Evidence System keeps its own focused header.
10. **Film.** Done: plays in a dialog.
11. **Meta.** Done: per-route title, description, canonical and share tags in each route's own HTML, Organization JSON-LD, generated sitemap, favicon and touch icon from the OpenPinna mark, and the 1200x630 share card at `/og/openpinna-1200x630.jpg`.
12. **Production build.** Done: Manus plugins removed, Evidence pages load on demand, fonts self-hosted (no Google Fonts in the CSP), Supabase ref added to the CSP at build time. Every public page is rendered into its own HTML at build time (`client/src/entry-server.tsx`, `scripts/prerender.ts`) and hydrated in the browser; Leaflet loads separately after the page. Photos and the logo are served as AVIF or WebP at the width each screen needs (`pnpm images`, `client/src/lib/photos.ts`).
13. **Analytics.** Ready: set `VITE_CF_ANALYTICS_TOKEN` and the build adds the Cloudflare Web Analytics beacon.
14. **Images.** Done: logo and mark from the pitch deck's embedded logo; the hero, community and evidence photos are the exact files the live site serves. The atlas is an interactive Leaflet map and needs no outline image.
15. **Matches the live site.** Done: every page compared side by side with the original code on desktop and phone. Two drifts fixed: the How it works and Responsible AI menu links are back, and the platform list shows its numbers again.

## Step 3: Vercel

`vercel.json` holds the build settings, so the dashboard only needs the root directory and the variables.

1. Project → Settings → Build and Deployment:
   - **Root Directory:** leave empty (the repository root). It must not be `backend` or anything under `services/`.
   - Framework Preset: Vite. Build command, install command and output directory come from `vercel.json` (`pnpm run build`, `pnpm install --frozen-lockfile`, `dist/public`).
   - Node.js version: 22.x.
2. Settings → Environment Variables (Production and Preview):
   - Front end, public by design: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_TURNSTILE_SITE_KEY`, `VITE_CF_ANALYTICS_TOKEN` (optional).
   - Server only: `TURNSTILE_SECRET_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `NOTIFY_TO=hello@openpinna.ca`, `NOTIFY_FROM=OpenPinna <forms@openpinna.ca>`.
   - Until these are set the site works, the forms answer "not available yet" with the hello@ address, and Evidence System sign-in stays closed.
3. Create a Cloudflare Turnstile widget for `openpinna.ca` and the Vercel preview domain; its site key is `VITE_TURNSTILE_SITE_KEY` and its secret is `TURNSTILE_SECRET_KEY`.
4. Redeploy. To test the forms locally, run `npx vercel dev`.
5. Settings → Domains: `openpinna.ca` is connected to Production and `www.openpinna.ca` redirects to it (308). Done on Dec 4, 2026; the DNS records are in Step 5.

## Step 4: Email

openpinna.ca mail is hosted at IONOS (MX `mx00`/`mx01.ionos.com`).

1. Make sure these addresses exist at IONOS, as mailboxes or forwards: `hello@`, `support@`, `privacy@`, `security@` openpinna.ca. The site and legal pages use them.
2. Add DKIM and DMARC records for openpinna.ca at IONOS (SPF is already there).
3. Verify `openpinna.ca` in Resend for `forms@openpinna.ca`, adding the records Resend shows at IONOS.

## Step 5: Point openpinna.ca at Vercel

openpinna.ca DNS is at IONOS (`www` points to Manus today). In IONOS → Domains & SSL → openpinna.ca → DNS:

1. `@`: replace the A/AAAA records with **A `216.198.79.1`**.
2. `www`: change the CNAME from `cname.manus.space` to **`4cd55db1e58bc89f.vercel-dns-017.com`**.
3. Leave the MX and SPF records alone so .ca email keeps working.
4. Once Vercel shows Valid Configuration for both names, remove the custom domain from Manus.

## Step 6: Verify every fix

Run each check against production and record the result in the PR.

- [ ] `curl -sI https://www.openpinna.ca/about` returns `308` with `location: https://openpinna.ca/about`
- [ ] `curl -sI https://openpinna.ca/does-not-exist` returns `404` and the 404 page
- [ ] Response headers include CSP, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, HSTS
- [ ] View-source on `/`, `/about`, `/data` shows prerendered content and each page's own title and canonical (`https://openpinna.ca/...`)
- [ ] `og:image` loads at its absolute URL; LinkedIn Post Inspector shows the preview
- [ ] The production JS bundle contains no `data-loc`, no email-password pair and no static token
- [ ] Evidence System: a non-invited email cannot sign up; an invited user without MFA cannot read evidence; with MFA they see only their organization's records; custody history cannot be edited
- [ ] Contact form: a submission without Turnstile is rejected; a valid one is stored in `inquiries`, emailed to hello@, and shows the success state on openpinna.ca
- [ ] No page shows the personal Gmail address
- [ ] Every atlas figure links to its primary source, and Canadian cities are labelled by name
- [ ] `/privacy`, `/terms`, `/security` and all 6 Journal articles load and are linked
- [ ] The mobile menu closes on Escape; a skip link is present; Lighthouse accessibility score is 95 or higher
