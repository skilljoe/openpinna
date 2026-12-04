-- Upgrade test, part 1: data written under the first migrations only (custody hash v1,
-- unchained audit log). Runs before the 20261205 migrations.
\set ON_ERROR_STOP 1
insert into auth.users (id) values ('11111111-1111-1111-1111-111111111111');
insert into public.organizations (id, name) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Dept A');
insert into public.memberships values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111','investigator');
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2","role":"authenticated"}', false);
set role authenticated;
insert into public.evidence_items (id, org_id, title, sha256) values
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Legacy item', repeat('a',64));
insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','UPLOAD_VERIFIED','x'),
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','VIEW','x');
reset role;
