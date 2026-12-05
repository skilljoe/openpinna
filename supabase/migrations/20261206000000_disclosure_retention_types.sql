-- Disclosure and retention, part 1 of 2: new enum values. Postgres requires new enum values to be
-- committed before any function or check uses them, so they ship in their own migration.

alter type public.custody_action add value if not exists 'DISCLOSED';
alter type public.custody_action add value if not exists 'DISCLOSURE_OPENED';
alter type public.custody_action add value if not exists 'DISCLOSURE_REVOKED';
alter type public.custody_action add value if not exists 'HOLD_PLACED';
alter type public.custody_action add value if not exists 'HOLD_RELEASED';
alter type public.custody_action add value if not exists 'DISPOSITION_REQUESTED';
alter type public.custody_action add value if not exists 'DISPOSITION_APPROVED';
alter type public.custody_action add value if not exists 'DISPOSITION_REJECTED';
alter type public.custody_action add value if not exists 'DISPOSED';

alter type public.evidence_status add value if not exists 'disposed';
