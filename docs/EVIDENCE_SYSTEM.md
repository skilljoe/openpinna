# OpenPinna Evidence System: the secure evidence core (phase 1) and disclosure and retention (phase 2)

Plan, competitor teardown and roadmap: [OpenPinna Evidence: teardown, architecture and build plan](https://claude.ai/artifact/W9s6BzuAMsBTWiFb8LQEQB).

Phase 1 delivers cases, large-file ingest straight to storage, an independent integrity check of every file, a hash-chained chain of custody, a hash-chained audit log, and recorded, short-lived access to files. Every access rule lives in the database.

Phase 2 adds Crown disclosure packages (expiring, revocable private links with a page watermark and a recipient access log), signed verification manifests that anyone can check offline, retention schedules by offence category, legal holds that also lock the stored file, and disposal that needs an admin's request plus two other approvers.

## How it fits together

| Part | Where | What it does |
| --- | --- | --- |
| Database | `supabase/migrations/` | Organizations, roles, cases (optionally restricted), evidence, custody chain v2, audit chain, integrity job queue. Row-level security plus security-definer functions; clients cannot update or delete history. |
| File API | `api/evidence/[action].ts` (one function for every `/api/evidence/*` endpoint, listed in `api/_lib/routes.ts`; the Hobby plan allows 12 functions per deployment), `api/_lib/evidence.ts` | Signs 15-minute upload-part links and 5-minute view/download links. Holds no access rules: every decision is a database function called with the member's own token. |
| Integrity check | `shared/integrity-core.ts` | Re-hashes the stored object (never the uploader's copy) and records VERIFIED, MISMATCH or FAILED. Used by the worker and by `POST /api/evidence/verify`. |
| Integrity worker | `services/integrity-worker/` | Long-running service for files of any size. Listens for new jobs and polls as a fallback. |
| Workspace | `client/src/pages/EvidenceWorkspace.tsx`, `client/src/lib/evidenceUpload.ts` | Cases, drag-and-drop upload with progress, integrity status, file viewer, reasoned downloads, notes, custody timeline re-verified in the browser. |
| Governance | `supabase/migrations/20261206000*`, `api/_lib/governance.ts`, `api/_lib/routes.ts` (`/api/evidence/{hold-*,dispose,manifest,signing-key}`, `/api/disclosure/*`), `client/src/pages/evidence/CaseGovernance.tsx` | Retention, holds, disposal, disclosure and manifests (phase 2, below). |
| Recipient page | `client/src/pages/DisclosurePortal.tsx` (`/evidence/disclose#<token>`) | What a disclosure recipient sees: the package, exact originals, the watermark, the manifest. |
| Verifier | `shared/custody.ts`, `client/src/pages/VerifyManifest.tsx` (`/evidence/verify`), `tools/verify-manifest.ts` | Checks a manifest's signature, every custody hash and each file, in the browser or offline. |

## Phase 2: disclosure and retention

### Retention
Each organization keeps retention schedules (name, offence category, length in days after closure, or indefinite, plus the legal basis). A schedule's length cannot change after creation (column grants), so no retention date moves silently: to change a period, add a schedule and retire the old one. `set_case_retention` is the only way to give a case a schedule, and it is refused while a disposal is open. The clock starts at `cases.closed_at`, which a trigger keeps (the first closure counts; reopening clears it). `retention_status(case)` gives each item's keep-until date, hold state and the reason it cannot be disposed of yet.

### Legal holds
An investigator or admin places a hold on a whole case (including items added later) or one item, with a reason and optional authority (court file). Only an admin releases it, with a reason. Each affected item gets `HOLD_PLACED` / `HOLD_RELEASED` in its custody chain. The database refuses disposal of anything on hold. The API then sets the S3 Object Lock legal hold on the exact stored version through the evidence service role, and records it (`storage_hold_applied`) only after storage confirms; failures are kept (`storage_hold_error`) and retried from the workspace or on the next hold change. Supabase Storage (the demo) has no legal holds, so there the database alone enforces them and the workspace says so.

### Disposal
1. An admin requests disposal of an item whose retention date has passed and that has no hold.
2. Two admins or auditors other than the requester approve; a rejection needs a reason and ends the request.
3. An admin carries it out. The database re-checks everything (`authorize_disposal`, then `worker.disposal_target` returns a blocker such as a hold placed after approval). Storage deletes every version and delete marker of the object (bypassing the GOVERNANCE retention, which only this path may do) and the API confirms the object is gone.
4. `worker.record_disposal` marks the item `disposed` and writes `DISPOSED` naming the request and approvers. The record, its fingerprint and its whole custody chain are kept, so the history of a destroyed file still verifies. If storage refuses, nothing is marked and the error is shown on the request.

### Disclosure
`create_disclosure_package` (investigator or admin, verified items of one case, expiry 1 hour to 90 days) returns a 32-byte random token once; only its SHA-256 is stored. The link puts the token after `#` (`/evidence/disclose#<token>`), so it never appears in request lines, server logs or Referer headers, and the page is served with `Referrer-Policy: no-referrer`. The recipient's page posts the token to `/api/disclosure/*`, which calls `worker.disclosure_*` as the evidence service role: every open, view, download and manifest download goes to `disclosure_access_log` (time, IP, user agent), and file access writes `DISCLOSURE_OPENED` to the item's chain as `system:disclosure-portal`, naming the package (not the recipient). Recipients receive exact originals, because watermarking a file would change its SHA-256 and break verification; the watermark (recipient, package, time) is drawn over the page and the viewer instead. Expired, revoked and wrong tokens all get the same message.

### Verification manifests
`evidence_manifest` (investigators, auditors, admins; recorded as `EXPORT`) and the recipient's manifest list each item's fingerprints and full custody chain (`openpinna-manifest/1`). The API signs it with Ed25519 over canonical JSON (sorted keys, no whitespace) using `EVIDENCE_SIGNING_KEY`; `/api/evidence/signing-key` publishes the public key and key id (first 16 hex characters of the SHA-256 of the raw public key). `/evidence/verify` and `node --experimental-strip-types tools/verify-manifest.ts manifest.json files/ --key-id <id>` check the signature, recompute every custody hash and link, confirm the verified hash appears in a `HASH_VERIFIED` event, and compare each file's SHA-256. Nothing is uploaded.

### Who can do what
| Action | viewer | investigator | auditor | admin |
| --- | --- | --- | --- | --- |
| See schedules, holds, packages, disposal requests | yes | yes | yes | yes |
| Set a case's schedule, place a hold, create or revoke a disclosure | | yes | | yes |
| Export a manifest | | yes | yes | yes |
| Approve or reject a disposal (not one's own request) | | | yes | yes |
| Add or retire schedules, release holds, request, cancel or carry out disposal | | | | yes |

All of these need two-step sign-in.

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
| `pnpm test:db` | Fresh install: about 90 access checks across roles, MFA, restricted cases, cross-organization isolation, worker-only functions, audit tampering detected, no privileges for anonymous visitors even with Supabase's default grants. Phase 2: retention dates, holds, disposal approvals and blockers, disclosure tokens and access, manifests, chain recomputation, and minimal privileges for the service role. Concurrency: 8 sessions writing 200 custody events to one item keep a linked chain. Upgrade: data written before phase 1 keeps its hashes and continues the chain. |
| `pnpm test:e2e` | Real Postgres, real API handlers, real worker code, and an S3-compatible server with Object Lock (moto): a 20 MiB video goes browser to verified; tampering in storage and a lying device are both caught; an incomplete upload cannot be completed; no MFA means no upload; the API's immediate check works through a login role that can do nothing else. Phase 2: a legal hold locks the stored version (storage refuses even a governance-bypass delete) and releases; disposal with an expired schedule and two approvers deletes every version through a GOVERNANCE lock and keeps a verifiable record; a hold placed after approval stops it; a disclosure link gives exact originals, logs every access, and its signed manifest passes the browser verifier and the offline tool (and fails for a changed file or another key). Needs `pip install "moto[server]"`. |

## Deploying

### Demo (Supabase free plan, as chosen on 2026-12-04)

Supabase project `openpinna`, region ca-central-1. Files use Supabase Storage through its S3 interface, bucket `evidence` (private, 50 MB per file on the free plan).

1. Apply the migrations in order (Supabase CLI `supabase db push`, or paste each file into the SQL editor).
2. Storage → S3 Configuration: enable the S3 connection and create an access key.
3. Create the login role the API uses for the immediate check and for the phase 2 service functions (SQL editor; choose a long random password). It can call only the `worker.*` functions those roles are granted:
   ```sql
   create role openpinna_verifier login password '<long random password>';
   grant integrity_worker, evidence_service to openpinna_verifier;
   ```
   In production, use separate login roles: one granted `integrity_worker` for the worker, and one granted `evidence_service` (and `integrity_worker`) for the API, set as `EVIDENCE_SERVICE_DATABASE_URL`.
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
   | `EVIDENCE_SERVICE_DATABASE_URL` | optional; defaults to `INTEGRITY_DATABASE_URL` |
   | `EVIDENCE_SIGNING_KEY` | the manifest signing key: base64 of 32 random bytes, from `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Keep it secret; changing it changes the published key id. Without it manifests are produced unsigned and say so. |

   `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (already documented in `DEPLOY.md`) let the workspace sign in.

Limits of the demo setup, by design of the free plan: no write-once storage (Supabase Storage has no Object Lock, legal holds or versioning, so the custody record carries the object's ETag instead of a version id, and legal holds are enforced by the database only), 50 MB per file, no daily backups, and the project pauses after a week without use. It is for demonstrations, not real evidence.

### Production (when real agencies store evidence)

- Storage: an S3 bucket in ca-central-1 created with Object Lock, versioning on, a default retention rule in GOVERNANCE mode (COMPLIANCE mode would make court-ordered or scheduled disposal impossible before the lock ends), SSE-KMS with a key per agency, public access blocked, and CORS allowing `PUT` from `https://openpinna.ca` with `ETag` exposed. Set `EVIDENCE_OBJECT_LOCK_DAYS` and `EVIDENCE_KMS_KEY_ID`, and unset `EVIDENCE_S3_ENDPOINT`.
- API credentials: `s3:PutObject`, `s3:GetObject`, `s3:GetObjectVersion`, `s3:ListMultipartUploadParts`, `s3:AbortMultipartUpload`, `s3:PutObjectLegalHold`, `s3:GetObjectLegalHold`, `s3:ListBucketVersions`, `s3:DeleteObject`, `s3:DeleteObjectVersion` and `s3:BypassGovernanceRetention` on the bucket. No other identity should hold `s3:BypassGovernanceRetention` or `s3:PutObjectLegalHold`. Worker credentials: `s3:GetObject`, `s3:GetObjectVersion` only.
- Worker: `docker build -f services/integrity-worker/Dockerfile -t openpinna-integrity-worker .` and run it (AWS Fargate, Fly.io or Render) with `DATABASE_URL` for a login role granted `integrity_worker` (direct connection, not the transaction pooler, so `LISTEN` works) and the read-only storage credentials.
- Database: Supabase Pro or Team in ca-central-1 (daily backups, no pausing).

## Still to build

In later phases, as set out in the plan: resuming an upload after the page is closed, redaction, transcription and search, importers, signed chain checkpoints anchored outside OpenPinna, and email delivery of disclosure links. Disposal of the custody record itself is deliberately not offered: the record of a destroyed file is evidence of its proper destruction.
