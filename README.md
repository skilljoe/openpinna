# openpinna
OpenPinna: Open-source incident response and automated records assistant for law enforcement. Real-time voice copilot with CJIS-compliant, air-gapped deployment and jurisdictional customization.

## Website (openpinna.ca)

See [docs/DEPLOY.md](docs/DEPLOY.md) for hosting, the Evidence System database, forms, and the launch checklist.

Evidence System (cases, direct-to-storage uploads, independent integrity checks, hash-chained custody and audit): see [docs/EVIDENCE_SYSTEM.md](docs/EVIDENCE_SYSTEM.md).

Tests:

- Database access model, concurrency and upgrade: `pnpm test:db` (needs Postgres 16)
- Unit tests (API, browser hash checks, integrity check): `pnpm test` (Node 22+)
- End-to-end upload flow: `pnpm test:e2e` (Postgres 16 and `moto[server]`)
