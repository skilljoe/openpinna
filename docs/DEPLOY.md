# Moving OpenPinna to openpinna.com on Vercel + Supabase

This is the full plan for applying the December 2026 site audit. Nothing in it removes a feature: every fix builds the real version.

## What is in this branch

| Area | Files | Status |
| --- | --- | --- |
| Evidence System database: invite-only accounts, MFA, roles, organization isolation, hash-chained chain of custody, audit log | `supabase/migrations/`, `supabase/tests/` | Written and tested against Postgres 16 (`supabase/tests/run_local.sh`) |
| Contact and access-request backend: Turnstile captcha, honeypot, Supabase storage, email notification | `api/` (Vercel Functions) | Written and tested (`pnpm test`) |
| Security headers, redirects (including openpinna.ca → openpinna.com), robots, sitemap, real 404 page | `vercel.json`, `client/public/` | Written |
| Balanced site copy | [Site copy v2 doc](https://claude.ai/artifact/NNx5ft9YmoHft9WQqft5dT) | Draft for review |
| 8 insight cards, 6 Journal articles | `content/insights.json`, `content/journal/` | Written, every fact sourced |
| Privacy, Terms, Security pages | `content/legal/` | Written; Privacy and Terms need legal review |
| Per-page titles, descriptions, Organization JSON-LD | `content/seo.json` | Written |
| Atlas sourcing ledger and rules | `data/atlas-sources.csv`, `data/METHODOLOGY.md` | 6 places verified; the rest labelled "official record being compiled" |

## Blockers (owner: Joey)

1. **openpinna.com is on registrar hold.** RDAP shows status `client hold` at Amazon Registrar, so the domain does not resolve. In AWS: Route 53 → Registered domains → openpinna.com → resend the registrant email verification (or fix billing). DNS is already on Cloudflare (`alina` / `jeff`.ns.cloudflare.com).
2. **Vercel project settings.** The project was imported with Root Directory `backend`, so Vercel tried to build the Python prototype. Set Root Directory to the repository root (see Step 3).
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
5. Record the project ref and keys. The **publishable** key goes in the front end. The **secret** key goes only into Vercel as `SUPABASE_SECRET_KEY` (server-side, never `VITE_`).

## Step 2: Front-end changes

1. **Evidence System sign-in.** Done: Supabase Auth with a required authenticator code, request-access and password-reset pages, and a workspace that verifies custody hashes in the browser. The preview password is gone.
2. **Contact form.** Done: posts to `/api/contact` with Turnstile, a honeypot and an inline success state.
3. **Contact details.** Done: company addresses everywhere.
4. **Copy.** Done: approved hero, sections, footer line and insight cards.
5. **Atlas data.** Done: `client/src/data/atlas.json`, checked against the ledger by `client/src/lib/atlas.test.ts`.
6. **Calculator units.** Done.
7. **Journal.** Done: `/journal` and six essays.
8. **Legal pages.** Done: `/privacy`, `/terms`, `/security`. Privacy and Terms show a draft note until legal review is complete; remove `status: draft...` from their front matter to take it off.
9. **Shared layout.** Done on public pages: shared header and footer, skip link, Escape closes the menu. The Evidence System keeps its own focused header.
10. **Film.** Done: plays in a dialog.
11. **Meta.** Done: per-route title, description, canonical and share tags in each route's own HTML, Organization JSON-LD, generated sitemap, favicon and touch icon from the OpenPinna mark, and the 1200x630 share card at `/og/openpinna-1200x630.jpg`.
12. **Production build.** Done: Manus plugins removed, Evidence pages load on demand, fonts self-hosted (no Google Fonts in the CSP), Supabase ref added to the CSP at build time. Still to do: render page body text into the HTML at build time (each route currently gets its own metadata, with the body rendered in the browser), and WebP/AVIF images at 1x and 2x.
13. **Analytics.** Ready: set `VITE_CF_ANALYTICS_TOKEN` and the build adds the Cloudflare Web Analytics beacon.
14. **Images.** Done: logo and mark from the pitch deck's embedded logo; the hero, community and evidence photos are the exact files the live site serves. The atlas is an interactive Leaflet map and needs no outline image.
15. **Matches the live site.** Done: every page compared side by side with the original code on desktop and phone. Two drifts fixed: the How it works and Responsible AI menu links are back, and the platform list shows its numbers again.

## Step 3: Vercel

`vercel.json` holds the build settings, so the dashboard only needs the root directory and the variables.

1. Project → Settings → Build and Deployment:
   - **Root Directory:** leave empty (the repository root). It must not be `backend`.
   - Framework Preset: Vite. Build command, install command and output directory come from `vercel.json` (`pnpm run build`, `pnpm install --frozen-lockfile`, `dist/public`).
   - Node.js version: 22.x.
2. Settings → Environment Variables (Production and Preview):
   - Front end, public by design: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_TURNSTILE_SITE_KEY`, `VITE_CF_ANALYTICS_TOKEN` (optional).
   - Server only: `TURNSTILE_SECRET_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `NOTIFY_TO=hello@openpinna.com`, `NOTIFY_FROM=OpenPinna <forms@openpinna.com>`.
   - Until these are set the site works, the forms answer "not available yet" with the hello@ address, and Evidence System sign-in stays closed.
3. Create a Cloudflare Turnstile widget for `openpinna.com` and the Vercel preview domain; its site key is `VITE_TURNSTILE_SITE_KEY` and its secret is `TURNSTILE_SECRET_KEY`.
4. Redeploy. To test the forms locally, run `npx vercel dev`.
5. Settings → Domains: add `openpinna.com` and `www.openpinna.com` (redirect www to the apex). openpinna.com's DNS is on Cloudflare: add the records Vercel shows, with the Cloudflare proxy off (grey cloud).
6. Optional: rename the project from `backend` to `openpinna`.

## Step 4: Email

1. Set up mailboxes on openpinna.com (Google Workspace or Fastmail): `hello@`, `support@`, `privacy@`, `security@`.
2. Add their MX, SPF, DKIM and DMARC records in the openpinna.com DNS zone (Cloudflare).
3. Verify `openpinna.com` in Resend for `forms@openpinna.com`.

## Step 5: Make openpinna.ca redirect to openpinna.com

openpinna.ca DNS is at IONOS today (`www` points to Manus).

1. In Vercel → Settings → Domains, add `openpinna.ca` and `www.openpinna.ca` and set both to **Redirect to openpinna.com** (permanent). `vercel.json` also redirects these hosts, path included.
2. At IONOS, replace the Manus records with the records Vercel shows for each name. Leave the MX records alone so .ca email keeps working.
3. Remove the custom domain from Manus once the redirect is verified.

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
