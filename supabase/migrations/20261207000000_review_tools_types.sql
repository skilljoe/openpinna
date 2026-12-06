-- Review tools, part 1 of 2: new custody actions. Postgres requires new enum values to be
-- committed before any function uses them, so they ship in their own migration.

alter type public.custody_action add value if not exists 'DERIVATIVE_CREATED';
alter type public.custody_action add value if not exists 'TEXT_EXTRACTED';
alter type public.custody_action add value if not exists 'TRANSCRIBED';
alter type public.custody_action add value if not exists 'TRANSCRIPT_EDITED';
alter type public.custody_action add value if not exists 'REDACTION_CREATED';
