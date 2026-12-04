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
12. **Production build.** Done: Manus plugins removed, Evidence pages load on demand, fonts self-hosted (no Google Fonts in the CSP). Still to do: render page body text into the HTML at build time (each route currently gets its own metadata, with the body rendered in the browser), and WebP/AVIF images at 1x and 2x.
13. **Analytics.** Ready: set `VITE_CF_ANALYTICS_TOKEN` and the build adds the Cloudflare Web Analytics beacon.
14. **Images.** Logo and mark are in `client/public/brand/`, taken from the pitch deck's embedded logo. The hero, community and evidence photos and the North America outline still need to come from the Manus export (see that folder's README).

## Step 3: Cloudflare Pages

1. Create a Pages project from this repository. Build command: `pnpm install --frozen-lockfile && pnpm run build`. Output directory: `dist/public`. Node 22.
   Front-end build variables (public by design): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_TURNSTILE_SITE_KEY`, `VITE_CF_ANALYTICS_TOKEN`.
2. Environment variables (Production): `TURNSTILE_SECRET_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `NOTIFY_TO=hello@openpinna.com`, `NOTIFY_FROM=OpenPinna <forms@openpinna.com>`.
3. The build fills the Supabase project ref into the CSP in `_headers` from `VITE_SUPABASE_URL`.
4. Create a Turnstile widget for `openpinna.com`; its site key is `VITE_TURNSTILE_SITE_KEY` and its secret is `TURNSTILE_SECRET_KEY`.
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
