# OpenPinna Evidence System: phase 1, the secure evidence core

Plan, competitor teardown and roadmap: [OpenPinna Evidence: teardown, architecture and build plan](https://claude.ai/artifact/W9s6BzuAMsBTWiFb8LQEQB).

Phase 1 delivers cases, large-file ingest straight to storage, an independent integrity check of every file, a hash-chained chain of custody, a hash-chained audit log, and recorded, short-lived access to files. Every access rule lives in the database.

## How it fits together

| Part | Where | What it does |
| --- | --- | --- |
| Database | `supabase/migrations/` | Organizations, roles, cases (optionally restricted), evidence, custody chain v2, audit chain, integrity job queue. Row-level security plus security-definer functions; clients cannot update or delete history. |
| File API | `api/evidence/*.ts`, `api/_lib/evidence.ts` | Signs 15-minute upload-part links and 5-minute view/download links. Holds no access rules: every decision is a database function called with the member's own token. |
| Integrity check | `shared/integrity-core.ts` | Re-hashes the stored object (never the uploader's copy) and records VERIFIED, MISMATCH or FAILED. Used by the worker and by `api/evidence/verify.ts`. |
| Integrity worker | `services/integrity-worker/` | Long-running service for files of any size. Listens for new jobs and polls as a fallback. |
| Workspace | `client/src/pages/EvidenceWorkspace.tsx`, `client/src/lib/evidenceUpload.ts` | Cases, drag-and-drop upload with progress, integrity status, file viewer, reasoned downloads, notes, custody timeline re-verified in the browser. |

### Upload, step by step

1. The browser computes the file's SHA-256 in a Web Worker (`hashWorker.ts`, 8 MiB slices, so multi-gigabyte files never sit in memory).
2. `POST /api/evidence/upload-start` calls `begin_evidence_upload()` as the member. The database checks role, two-step sign-in and case access, creates the item (status `uploading`), records `INGEST_STARTED` with the claimed hash, and picks the storage key. The API opens a multipart upload at that key (with Object Lock retention and KMS when configured).
3. The browser sends parts straight to storage, 4 at a time, each retried up to 4 times.
4. `POST /api/evidence/upload-complete` lists the parts from storage itself, refuses if any byte is missing, assembles the object, checks its size, then calls `complete_evidence_upload()` (status `verifying`, `UPLOAD_RECEIVED`, job queued, `pg_notify`).
5. `POST /api/evidence/verify` re-hashes files up to 1 GiB at once; the worker handles anything larger or anything left over. Only a server-side hash equal to the device's hash makes an item `verified`. A difference is recorded as `HASH_MISMATCH` with both values, and the file can no longer be opened.

### Opening a file

`POST /api/evidence/access` calls `record_evidence_access()`, which checks access, refuses anything not `verified`, requires a reason of at least 5 characters for downloads, writes the `VIEW` or `DOWNLOAD` custody event, and only then returns the storage location. The API signs a 5-minute link to the exact stored version that was verified.

### Hash chains

- **Custody v2** (`private.custody_hash_input_v2`): `v2|prev|evidence|chain_index|actor_id|actor_label|action|<bytes>:note|file_sha256|UTC time`. The note is length-prefixed so no note can shift later fields. `chain_index` is assigned under the item's lock, so concurrent writers can never make a valid chain look broken (the earlier version ordered by `sequence`, which is assigned before the lock). Version 1 events keep their original hashes and still verify. The browser recomputes both versions (`custodyHash.ts`, fixtures produced by Postgres).
- **Audit log** (`private.audit_hash_input`): chained per organization, with the changed fields (`from`/`to`) for every update. Auditors and admins run `select * from verify_audit_chain('<org id>')`.
- **System actor**: the integrity check is recorded as `system:integrity-worker`. Clients cannot claim it: the label is accepted only with no signed-in user, outside the client roles, from inside the worker functions.

## Tests

| Command | What it proves |
| --- | --- |
| `pnpm test` | API handlers (validation, part maths, storage list-based completion, error mapping, no leaks), browser hash compatibility with Postgres for v1 and v2, integrity check core (partial streams, wrong bucket, time budget). |
| `pnpm test:db` | Fresh install: about 90 access checks across roles, MFA, restricted cases, cross-organization isolation, worker-only functions, audit tampering detected, no privileges for anonymous visitors even with Supabase's default grants. Concurrency: 8 sessions writing 200 custody events to one item keep a linked chain. Upgrade: data written before phase 1 keeps its hashes and continues the chain. |
| `pnpm test:e2e` | Real Postgres, real API handlers, real worker code, and an S3-compatible server with Object Lock (moto): a 20 MiB video goes browser to verified; tampering in storage and a lying device are both caught; an incomplete upload cannot be completed; no MFA means no upload; the API's immediate check works through a login role that can do nothing else. Needs `pip install "moto[server]"`. |

## Deploying

### Demo (Supabase free plan, as chosen on 2026-12-04)

Supabase project `openpinna`, region ca-central-1. Files use Supabase Storage through its S3 interface, bucket `evidence` (private, 50 MB per file on the free plan).

1. Apply the migrations in order (Supabase CLI `supabase db push`, or paste each file into the SQL editor). Two of them drop and recreate row-level security policies, so they need someone to approve them.
2. Storage → S3 Configuration: enable the S3 connection and create an access key.
3. Create the login role for the immediate check (SQL editor; choose a long random password):
   ```sql
   create role openpinna_verifier login password '<long random password>';
   grant integrity_worker to openpinna_verifier;
   ```
4. Vercel environment variables (Production):

   | Variable | Value |
   | --- | --- |
   | `SUPABASE_URL` | `https://hvvufnzbfrwyaqfmywjc.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | the project's publishable key |
   | `EVIDENCE_S3_ENDPOINT` | `https://hvvufnzbfrwyaqfmywjc.storage.supabase.co/storage/v1/s3` |
   | `EVIDENCE_S3_REGION` | `ca-central-1` |
   | `EVIDENCE_S3_FORCE_PATH_STYLE` | `true` |
   | `EVIDENCE_S3_BUCKET` | `evidence` |
   | `EVIDENCE_S3_ACCESS_KEY_ID`, `EVIDENCE_S3_SECRET_ACCESS_KEY` | from step 2 |
   | `EVIDENCE_MAX_BYTES` | `52428800` (the free plan's 50 MB limit) |
   | `INTEGRITY_DATABASE_URL` | the transaction pooler URL with user `openpinna_verifier.hvvufnzbfrwyaqfmywjc` and the password from step 3 |

   `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (already documented in `DEPLOY.md`) let the workspace sign in.

Limits of the demo setup, by design of the free plan: no write-once storage (Supabase Storage has no Object Lock or versioning, so the custody record carries the object's ETag instead of a version id), 50 MB per file, no daily backups, and the project pauses after a week without use. It is for demonstrations, not real evidence.

### Production (when real agencies store evidence)

- Storage: an S3 bucket in ca-central-1 created with Object Lock, versioning on, a default retention rule, SSE-KMS with a key per agency, public access blocked, and CORS allowing `PUT` from `https://openpinna.ca` with `ETag` exposed. Set `EVIDENCE_OBJECT_LOCK_DAYS` and `EVIDENCE_KMS_KEY_ID`, and unset `EVIDENCE_S3_ENDPOINT`.
- API credentials: `s3:PutObject`, `s3:GetObject`, `s3:GetObjectVersion`, `s3:ListMultipartUploadParts`, `s3:AbortMultipartUpload` on the bucket. Worker credentials: `s3:GetObject`, `s3:GetObjectVersion` only.
- Worker: `docker build -f services/integrity-worker/Dockerfile -t openpinna-integrity-worker .` and run it (AWS Fargate, Fly.io or Render) with `DATABASE_URL` for a login role granted `integrity_worker` (direct connection, not the transaction pooler, so `LISTEN` works) and the read-only storage credentials.
- Database: Supabase Pro or Team in ca-central-1 (daily backups, no pausing).

## Phase 1 boundaries

Built in later phases, as set out in the plan: resuming an upload after the page is closed, disclosure packages and sharing, retention schedules and legal holds, redaction, transcription and search, importers, signed chain checkpoints and the open command-line verifier.
