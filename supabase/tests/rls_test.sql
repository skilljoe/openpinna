-- Verifies the access model. Run after local_auth_stub.sql and the migration.
\set ON_ERROR_STOP 1
insert into auth.users (id, email) values
 ('11111111-1111-1111-1111-111111111111','inv@a.test'),
 ('22222222-2222-2222-2222-222222222222','view@a.test'),
 ('33333333-3333-3333-3333-333333333333','other@b.test');
insert into public.organizations (id, name) values
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Dept A'), ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Dept B');
insert into public.memberships values
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111','investigator'),
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','22222222-2222-2222-2222-222222222222','viewer'),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','33333333-3333-3333-3333-333333333333','admin');
select count(*) = 3 as profiles_created from public.profiles;

create function pg_temp.as_user(uid text, aal text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'aal', aal, 'role','authenticated')::text, false) $$;

-- 1. Investigator with MFA can add evidence and record custody.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
insert into public.evidence_items (id, org_id, title, sha256) values
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Bodycam 0412', repeat('a',64));
insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','UPLOAD_VERIFIED','client-value-ignored');
insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','VIEW','x');
select count(*) = 2 as investigator_sees_chain,
       bool_and(hash_signature ~ '^[0-9a-f]{64}$') as server_hashes,
       (array_agg(prev_hash order by sequence))[2] = (array_agg(hash_signature order by sequence))[1] as chain_links
from public.custody_events;
reset role;

-- 2. Same investigator WITHOUT MFA sees nothing.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal1');
set role authenticated;
select count(*) = 0 as no_mfa_no_access from public.evidence_items;
reset role;

-- 3. Viewer with MFA can read, and their views are recorded, but they cannot add other events.
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select count(*) = 1 as viewer_reads from public.evidence_items;
insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','VIEW','x');
select actor_id = '22222222-2222-2222-2222-222222222222' as viewer_view_recorded
from public.custody_events order by sequence desc limit 1;
do $$ begin
  insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
   ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','SEAL','x');
  raise exception 'FAIL viewer could seal';
exception when insufficient_privilege then raise notice 'PASS viewer non-view insert blocked';
end $$;
reset role;

-- 4. Other organization's admin sees nothing from Dept A.
select pg_temp.as_user('33333333-3333-3333-3333-333333333333','aal2');
set role authenticated;
select count(*) = 0 as cross_org_blocked from public.evidence_items;
select count(*) = 0 as cross_org_audit_blocked from public.audit_log where org_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
do $$ begin
  insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
   ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','VIEW','x');
  raise exception 'FAIL cross-org custody insert';
exception when others then raise notice 'PASS cross-org custody insert blocked: %', sqlerrm;
end $$;
reset role;

-- 5. Nobody can rewrite or delete custody history.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
do $$ begin
  update public.custody_events set note = 'tampered';
  raise exception 'FAIL update allowed';
exception when insufficient_privilege then raise notice 'PASS custody update blocked';
end $$;
do $$ begin
  delete from public.custody_events;
  raise exception 'FAIL delete allowed';
exception when insufficient_privilege then raise notice 'PASS custody delete blocked';
end $$;
-- 6. Self-promotion to admin is impossible.
do $$ begin
  update public.memberships set role = 'admin';
  raise exception 'FAIL role change allowed';
exception when insufficient_privilege then raise notice 'PASS role change blocked';
end $$;
reset role;

-- 7. Anonymous visitors cannot touch inquiries or access requests.
select set_config('request.jwt.claims', '{}', false);
set role anon;
do $$ begin
  insert into public.inquiries (name,email,message) values ('x','x@y.zz','hi');
  raise exception 'FAIL anon insert';
exception when insufficient_privilege then raise notice 'PASS anon inquiries blocked';
end $$;
do $$ begin
  perform * from public.evidence_items;
  raise exception 'FAIL anon read';
exception when insufficient_privilege then raise notice 'PASS anon evidence blocked';
end $$;
reset role;

-- 8. Hashes are recomputable from the stored row alone, in any session time zone.
set timezone = 'America/Toronto';
select bool_and(hash_signature = encode(extensions.digest(
         private.custody_hash_input(prev_hash, evidence_id, actor_id, action::text, note, created_at), 'sha256'), 'hex'))
       as hashes_recompute
from public.custody_events;
reset timezone;

-- 9. Custody events always need a signed-in actor.
select set_config('request.jwt.claims', '{}', false);
do $$ begin
  insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
   ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','UPLOAD_VERIFIED','x');
  raise exception 'FAIL custody event without actor';
exception when not_null_violation then raise notice 'PASS custody event without actor rejected';
end $$;

-- 10. Colleagues' names are visible with MFA; other organizations' are not.
update public.profiles set full_name = 'Inv A' where id = '11111111-1111-1111-1111-111111111111';
update public.profiles set full_name = 'Admin B' where id = '33333333-3333-3333-3333-333333333333';
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select count(*) filter (where full_name = 'Inv A') = 1 and count(*) filter (where full_name = 'Admin B') = 0 as colleague_names_scoped
from public.profiles;
reset role;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal1');
set role authenticated;
select count(*) = 1 as names_need_mfa from public.profiles;
reset role;

-- 11. Audit log captured the writes.
select count(*) >= 3 as audit_rows from public.audit_log;
select 'ALL CHECKS COMPLETED' as result;
