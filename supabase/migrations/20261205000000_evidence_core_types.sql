-- Evidence core, part 1 of 2: new enum values.
-- Postgres cannot use a newly added enum value in the same transaction that adds it,
-- so the values live in their own migration ahead of 20261205000100_evidence_core.sql.

alter type public.custody_action add value if not exists 'INGEST_STARTED';
alter type public.custody_action add value if not exists 'UPLOAD_RECEIVED';
alter type public.custody_action add value if not exists 'UPLOAD_CANCELLED';
alter type public.custody_action add value if not exists 'HASH_VERIFIED';
alter type public.custody_action add value if not exists 'HASH_MISMATCH';
alter type public.custody_action add value if not exists 'VERIFICATION_FAILED';
alter type public.custody_action add value if not exists 'NOTE';

create type public.case_status as enum ('open', 'closed', 'archived');
create type public.evidence_kind as enum ('video', 'audio', 'image', 'document', 'other');
create type public.evidence_status as enum ('uploading', 'verifying', 'verified', 'mismatch', 'failed', 'cancelled');
