# OpenPinna Evidence System: the secure evidence core (phase 1), disclosure and retention (phase 2) and review tools (phase 3)

Plan, competitor teardown and roadmap: [OpenPinna Evidence: teardown, architecture and build plan](https://claude.ai/artifact/W9s6BzuAMsBTWiFb8LQEQB).

Phase 1 delivers cases, large-file ingest straight to storage, an independent integrity check of every file, a hash-chained chain of custody, a hash-chained audit log, and recorded, short-lived access to files. Every access rule lives in the database.

Phase 2 adds Crown disclosure packages (expiring, revocable private links with a page watermark and a recipient access log), signed verification manifests that anyone can check offline, retention schedules by offence category, legal holds that also lock the stored file, and disposal that needs an admin's request plus two other approvers.

Phase 3 adds review tools: viewers for video, audio, images and PDF; redaction of faces, plates, screens and sound into a new copy (never the original), with in-browser suggestions; English and French transcription with versioned corrections; and full-text search across transcripts, document text (with OCR) and custody notes.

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
| Review tools | `supabase/migrations/20261207*`, `api/_lib/review.ts` (`/api/evidence/{viewer,derivative}`), `client/src/pages/evidence/review/`, `client/src/lib/{reviewApi,detect}.ts`, `shared/media/` | Viewers, transcripts, redaction, search (phase 3, below). |
| Media worker | `services/media-worker/` | Playback copies, thumbnails, waveforms, document text (OCR for scanned pages), English/French transcription (whisper.cpp), redaction rendering (ffmpeg, poppler). |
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

## Phase 3: review tools

### Processing
When an item passes its integrity check, the database queues work for the media worker: a browser-friendly playback copy (H.264/AAC MP4 for video, AAC for audio, JPEG for photos browsers cannot show), a thumbnail and a waveform for media, and text extraction for PDFs and plain text files. Pages of a PDF with almost no text layer are read by OCR (tesseract, English and French). Every derived file is stored under `derived/<org>/<item>/`, recorded with its own SHA-256 and the SHA-256 of the verified original it came from, and announced in the item's custody chain (DERIVATIVE_CREATED, TEXT_EXTRACTED). The worker refuses to process a download whose SHA-256 differs from the verified one and raises an `integrity_alert`.

### Viewers
`POST /api/evidence/viewer` records one VIEW ("Opened in the viewer") and returns inline links valid for an hour to the original and its playback copy. Video: frame-by-frame stepping at the file's frame rate, speeds from ¼× to 2×, millisecond clock, transcript that follows playback. Audio: waveform with redaction ranges shaded. Images: zoom to 800% and pan. PDF: pdf.js, page by page; its fonts, character maps and decoders are served from this site under `/vendor/pdfjs`. The playback copy is upright (rotation applied), so boxes drawn on it apply to the original exactly.

### Transcripts
Investigators and admins ask for a transcript in English, French, or detected (English or French). The worker runs whisper.cpp v1.8.3 with the `large-v3-turbo-q5_0` model on CPU; the engine, model name and model SHA-256 are stored with every transcript, and the worker refuses to start if the model file does not match `WHISPER_MODEL_SHA256` when that is set. Each machine transcript is a numbered version; a correction is saved by a person as a new version, with a reason of at least five characters, a SHA-256 of its text, and a TRANSCRIPT_EDITED custody event. Older versions stay readable. Machine transcripts are marked as such, and lines the model was unsure of are underlined.

### Redaction
A redaction is a written specification (`shared/media/spec.ts`; the database applies the same rules in `private.redaction_spec_problem`): boxes in fractions of the frame or page, each with a label (face, plate, screen, person, document, other), shown from a start to an end time and moving in a straight line between positions; and audio ranges that are silenced or covered by a 1 kHz tone. Drafts can be edited; rendering freezes the specification. The worker renders a **new file** (boxes padded by 2 pixels and filled solid black, audio ranges widened by 5 ms), records it with the SHA-256 of the specification and of the original, and writes REDACTION_CREATED to custody. PDFs are rendered page by page at 200 dpi, so a redacted PDF has no text layer under the boxes.

Suggestions run in the reviewer's browser with MediaPipe (BlazeFace short-range for faces, searched on the whole frame and in a 3 by 3 grid of tiles so smaller faces are found; EfficientDet-Lite0 for people and screens), with a tracker that turns detections into moving boxes (`shared/media/tracker.ts`). The runtime is served under `/vendor/mediapipe` and the models from `/models`, each checked against its published SHA-256 before use (`client/public/models/README.md`). Suggestions miss faces and box things that are not there; every one is marked as suggested and must be checked by a person. Licence plates are not detected: no model available here finds them reliably, so plates are always marked by hand.

A rendered copy can be viewed or downloaded with a reason (`POST /api/evidence/derivative`, recorded in the original's custody) and chosen instead of the original in a disclosure package. Manifests use format `openpinna-manifest/2`: each item lists its redacted copies, and a disclosed redacted copy is checked by the verifier against the original's SHA-256 and the specification's SHA-256.

### Search
`search_evidence` searches current transcripts, document text, custody notes and item titles, with English, French and accent-insensitive dictionaries combined (so `camion` finds `camions` and `vehicule` finds `véhicule`). It returns only what the member may see, and needs two-step sign-in. Snippets mark matches with `[[ ]]`; the page shows them as text.

### Disposal
Disposing of an item now also deletes its derived files from storage, its transcript text and its search text. The record of each (hashes, versions, custody events) remains, and the DISPOSED custody note counts what was deleted.

### Who can do what (phase 3)
| Action | viewer | investigator | auditor | admin |
| --- | --- | --- | --- | --- |
| Open the viewer, read transcripts and document text, search, view redacted copies | yes | yes | yes | yes |
| Ask for a transcript, correct one, make, render or discard redactions, retry processing | | yes | | yes |

## Tests

| Command | What it proves |
| --- | --- |
| `pnpm test` | API handlers (validation, part maths, storage list-based completion, error mapping, no leaks), browser hash compatibility with Postgres for v1 and v2, integrity check core (partial streams, wrong bucket, time budget). |
| `pnpm test:db` | Fresh install: about 90 access checks across roles, MFA, restricted cases, cross-organization isolation, worker-only functions, audit tampering detected, no privileges for anonymous visitors even with Supabase's default grants. Phase 2: retention dates, holds, disposal approvals and blockers, disclosure tokens and access, manifests, chain recomputation, and minimal privileges for the service role. Concurrency: 8 sessions writing 200 custody events to one item keep a linked chain. Upgrade: data written before phase 1 keeps its hashes and continues the chain. |
| `pnpm test:e2e` | Real Postgres, real API handlers, real worker code, and an S3-compatible server with Object Lock (moto): a 20 MiB video goes browser to verified; tampering in storage and a lying device are both caught; an incomplete upload cannot be completed; no MFA means no upload; the API's immediate check works through a login role that can do nothing else. Phase 2: a legal hold locks the stored version (storage refuses even a governance-bypass delete) and releases; disposal with an expired schedule and two approvers deletes every version through a GOVERNANCE lock and keeps a verifiable record; a hold placed after approval stops it; a disclosure link gives exact originals, logs every access, and its signed manifest passes the browser verifier and the offline tool (and fails for a changed file or another key). Needs `pip install "moto[server]"`. Phase 3: verified items get a playback copy, waveform, thumbnail and document text from the real worker code with real ffmpeg and poppler; a moving box and a tone are rendered and checked pixel by pixel and by sound level; a redacted copy is disclosed and verified; disposal deletes every derived file. |
| `pnpm test:ui` | The viewers and redaction editor in real Chromium (`client/review-harness.html`): boxes drawn, moved and interpolated between positions; frame stepping; audio ranges from the waveform; PDF pages drawn and boxed; face suggestions on a photograph of several people. Needs ffmpeg and a Playwright Chromium. |
| CI (`.github/workflows/ci.yml`) | Runs all of the above on every pull request, and builds the media worker image and runs its self-test inside it: English and French speech (made with espeak-ng) is transcribed and the language detected, a scanned page is read by OCR, and rotated video and photos are boxed upright. |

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
   The media worker gets its own login role, which can only claim and record media jobs:
   ```sql
   create role openpinna_media login password '<another long random password>';
   grant media_worker to openpinna_media;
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
- Media worker: `docker build -f services/media-worker/Dockerfile -t openpinna-media-worker .` (bundles ffmpeg, poppler, tesseract English and French, whisper.cpp v1.8.3 and its model; set the build argument `WHISPER_MODEL_SHA256` to pin the model). Run it with `DATABASE_URL` for a login role granted `media_worker` (direct connection), the storage settings and credentials (`EVIDENCE_S3_*`, `EVIDENCE_KMS_KEY_ID`), and optionally `WHISPER_MODEL_SHA256`, `WHISPER_THREADS`, `WORKER_CONCURRENCY` (default 1) and `MEDIA_WORKER_KINDS` (for example `proxy,extract_text,redact` on a small machine and `transcribe` on a larger one). Storage credentials: `s3:GetObject` and `s3:GetObjectVersion` on the bucket, and `s3:PutObject` and `s3:DeleteObject` on `derived/*` only. With Object Lock on, a derived file the worker uploads but cannot record stays locked until its retention ends; it is never linked to any item.
- Storage CORS: also allow `GET` (with `Range`) from `https://openpinna.ca`, so the PDF viewer can read documents and the redaction editor can read frames for suggestions.
- Database: Supabase Pro or Team in ca-central-1 (daily backups, no pausing).

## Still to build

In later phases, as set out in the plan: resuming an upload after the page is closed, importers, speaker labels in transcripts, automatic licence plate detection, redaction of Word and other office documents (today: PDF only), signed chain checkpoints anchored outside OpenPinna, and email delivery of disclosure links. Disposal of the custody record itself is deliberately not offered: the record of a destroyed file is evidence of its proper destruction.
