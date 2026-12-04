# openpinna
OpenPinna: Open-source incident response and automated records assistant for law enforcement. Real-time voice copilot with CJIS-compliant, air-gapped deployment and jurisdictional customization.

## Website (openpinna.com)

See [docs/DEPLOY.md](docs/DEPLOY.md) for hosting, the Evidence System database, forms, and the launch checklist.

Tests:

- Database access model: `supabase/tests/run_local.sh` (needs Postgres 16)
- Form backend: `node --test --experimental-strip-types functions/_lib/forms.test.ts` (Node 22+)
