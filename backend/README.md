# OpenPinna Evidence API

This directory contains an isolated FastAPI 3.12 service for the authorized Evidence System. The public React site remains a separate application.

## Run locally

1. Copy the required environment values into a deployment secret manager; do not commit `.env` files.
2. Start dependencies with `docker compose up -d db minio minio-init`.
3. Build and start the API with `docker compose up --build api`.
4. Apply the schema with `docker compose exec api alembic upgrade head`.
5. Open `/docs` at `http://localhost:8000/docs`.

Uploads and downloads use short-lived S3-compatible presigned URLs. The API never buffers large evidence files. Completion verification streams the staged object, compares its SHA-256 with the client claim, promotes it to a separate `worm/` key, and appends an audit entry. The database ledger uses a sequential hash chain and ORM-level mutation guards; production PostgreSQL permissions should additionally deny `UPDATE` and `DELETE` on `chain_of_custody` to the application role.

The implementation is an engineering baseline, not a legal or certification claim. ISO/IEC 27037 alignment, retention schedules, WORM/object-lock configuration, key management, incident response, and deployment authorization **require human verification** before production use.

## Roles

`ADMIN` and `INVESTIGATOR` can create cases and initiate/verify uploads. `AUDITOR` and `READ_ONLY` can authenticate and inspect permitted case/custody resources. Production deployment should add organization-level tenancy and case-scope authorization before handling real evidence.
