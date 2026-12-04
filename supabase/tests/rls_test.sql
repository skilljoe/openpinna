-- Verifies the access model. Run after local_auth_stub.sql and every migration.
-- Each check prints t or f; any f (or an exception) fails the run.
\set ON_ERROR_STOP 1
insert into auth.users (id, email) values
 ('11111111-1111-1111-1111-111111111111','inv@a.test'),
 ('22222222-2222-2222-2222-222222222222','view@a.test'),
 ('33333333-3333-3333-3333-333333333333','other@b.test'),
 ('44444444-4444-4444-4444-444444444444','admin@a.test'),
 ('55555555-5555-5555-5555-555555555555','auditor@a.test'),
 ('66666666-6666-6666-6666-666666666666','inv2@a.test');
insert into public.organizations (id, name) values
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Dept A'), ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Dept B');
insert into public.memberships values
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111','investigator'),
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','22222222-2222-2222-2222-222222222222','viewer'),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','33333333-3333-3333-3333-333333333333','admin'),
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','44444444-4444-4444-4444-444444444444','admin'),
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','55555555-5555-5555-5555-555555555555','auditor'),
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','66666666-6666-6666-6666-666666666666','investigator');
select count(*) = 6 as profiles_created from public.profiles;

create function pg_temp.as_user(uid text, aal text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'aal', aal, 'role','authenticated')::text, false) $$;
create function pg_temp.expect_error(sql text, label text) returns text language plpgsql as $$
begin
  execute sql;
  raise exception 'FAIL % was allowed', label;
exception when others then
  if sqlerrm like 'FAIL %' then raise; end if;
  return 'PASS ' || label || ': ' || sqlstate;
end $$;
grant execute on function pg_temp.expect_error(text, text) to authenticated, anon;

-- 1. An investigator with MFA opens a case and starts an upload through the API function.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
insert into public.cases (id, org_id, case_number, title) values
 ('c0000000-0000-0000-0000-00000000000a','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','24-001','Collision, King and Bay');
select evidence_id is not null and storage_key like 'org/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/case/c0000000-0000-0000-0000-00000000000a/evidence/%/original' as upload_started
from public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a', 'Bodycam 0412', 'AXON_0412.mp4', 'video/mp4', 1048576,
  repeat('a', 64), 'video', '2026-12-01T13:42:00Z', 'Camera X6039');
select status = 'uploading' and kind = 'video' and created_by = '11111111-1111-1111-1111-111111111111' as evidence_uploading
from public.evidence_items;
select count(*) = 1 and bool_and(action = 'INGEST_STARTED' and file_sha256 = repeat('a',64) and chain_index = 0 and hash_version = 2) as ingest_recorded
from public.custody_events;
select pg_temp.expect_error($$insert into public.evidence_items (org_id, title, sha256) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','x',repeat('b',64))$$, 'direct evidence insert');
select pg_temp.expect_error($$update public.evidence_items set status = 'verified'$$, 'client marks evidence verified');
select pg_temp.expect_error($$insert into public.custody_events (evidence_id, org_id, action, hash_signature) select id, org_id, 'HASH_VERIFIED', 'x' from public.evidence_items$$, 'client writes HASH_VERIFIED');
select pg_temp.expect_error($$insert into public.custody_events (evidence_id, org_id, action, hash_signature) select id, org_id, 'UPLOAD_VERIFIED', 'x' from public.evidence_items$$, 'client writes UPLOAD_VERIFIED');
insert into public.custody_events (evidence_id, org_id, action, note, hash_signature)
select id, org_id, 'NOTE', 'Officer notes: camera docked at 14:10', 'x' from public.evidence_items;
select count(*) = 2 as investigator_note_added from public.custody_events;
select pg_temp.expect_error($$select public.record_evidence_access(id, 'VIEW') from public.evidence_items$$, 'opening an unverified file');
select t.storage_bucket = 'evidence' and t.storage_key like 'org/%/original' and t.size_bytes = 1048576 as uploader_gets_target
from public.evidence_items e, public.upload_target(e.id) t;
select pg_temp.expect_error($$select storage_path from public.evidence_items$$, 'reading storage locations directly');
select pg_temp.expect_error($$select public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a','x','x.bin','application/octet-stream',1,'NOT-A-HASH')$$, 'malformed hash');
reset role;

select id as ev1 from public.evidence_items \gset

-- 2. Same investigator WITHOUT MFA sees nothing and cannot start uploads.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal1');
set role authenticated;
select count(*) = 0 as no_mfa_no_evidence from public.evidence_items;
select count(*) = 0 as no_mfa_no_cases from public.cases;
select pg_temp.expect_error($$select public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a','x','x.bin','application/octet-stream',1,repeat('c',64))$$, 'upload without MFA');
reset role;

-- 3. A viewer with MFA can read and their views are recorded, but they cannot add anything else.
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select count(*) = 1 as viewer_reads from public.evidence_items;
insert into public.custody_events (evidence_id, org_id, action, hash_signature)
select id, org_id, 'VIEW', 'x' from public.evidence_items;
select actor_id = '22222222-2222-2222-2222-222222222222' and actor_label is null as viewer_view_recorded
from public.custody_events order by chain_index desc limit 1;
select pg_temp.expect_error($$insert into public.custody_events (evidence_id, org_id, action, hash_signature) select id, org_id, 'SEAL', 'x' from public.evidence_items$$, 'viewer seals');
select pg_temp.expect_error($$insert into public.custody_events (evidence_id, org_id, action, hash_signature) select id, org_id, 'NOTE', 'x' from public.evidence_items$$, 'viewer adds a note');
select pg_temp.expect_error($$select public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a','x','x.bin','application/octet-stream',1,repeat('c',64))$$, 'viewer uploads');
select pg_temp.expect_error($$select * from public.upload_target((select id from public.evidence_items limit 1))$$, 'viewer reads the upload target');
select status = 'uploading' as viewer_reads_integrity_status from public.integrity_status((select id from public.evidence_items limit 1));
select pg_temp.expect_error($$insert into public.cases (org_id, case_number, title) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','24-009','x')$$, 'viewer opens a case');
select pg_temp.expect_error($$select * from public.verify_audit_chain('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')$$, 'viewer verifies audit log');
reset role;

-- 4. Another organization's admin sees nothing from Dept A.
select pg_temp.as_user('33333333-3333-3333-3333-333333333333','aal2');
set role authenticated;
select count(*) = 0 as cross_org_evidence_blocked from public.evidence_items;
select count(*) = 0 as cross_org_cases_blocked from public.cases;
select count(*) = 0 as cross_org_custody_blocked from public.custody_events;
select count(*) = 0 as cross_org_audit_blocked from public.audit_log where org_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
select pg_temp.expect_error(format($f$insert into public.custody_events (evidence_id, org_id, action, hash_signature) values (%L, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'VIEW', 'x')$f$, :'ev1'), 'cross-org custody insert');
select pg_temp.expect_error($$select public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a','x','x.bin','application/octet-stream',1,repeat('c',64))$$, 'cross-org upload');
select pg_temp.expect_error(format('select * from public.integrity_status(%L)', :'ev1'), 'cross-org integrity status');
select pg_temp.expect_error($$select * from public.verify_audit_chain('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')$$, 'cross-org audit verification');
reset role;

-- 5. Nobody can rewrite or delete history, or promote themselves.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select pg_temp.expect_error($$update public.custody_events set note = 'tampered'$$, 'custody update');
select pg_temp.expect_error($$delete from public.custody_events$$, 'custody delete');
select pg_temp.expect_error($$update public.audit_log set action = 'x'$$, 'audit update');
select pg_temp.expect_error($$delete from public.audit_log$$, 'audit delete');
select pg_temp.expect_error($$delete from public.evidence_items$$, 'evidence delete');
select pg_temp.expect_error($$update public.memberships set role = 'admin'$$, 'role change');
select pg_temp.expect_error($$update public.cases set org_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'$$, 'moving a case to another organization');
reset role;

-- 6. Restricted cases: only the creator, added people, admins and auditors.
select pg_temp.as_user('66666666-6666-6666-6666-666666666666','aal2');
set role authenticated;
insert into public.cases (id, org_id, case_number, title, restricted) values
 ('c0000000-0000-0000-0000-00000000000b','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','24-002','Internal review', true);
select count(*) = 2 as creator_sees_restricted from public.cases;
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select count(*) = 1 as restricted_hidden_from_colleague from public.cases;
select pg_temp.expect_error($$select public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000b','x','x.bin','application/octet-stream',1,repeat('c',64))$$, 'upload to a restricted case without access');
select pg_temp.expect_error($$insert into public.case_members (case_id, user_id) values ('c0000000-0000-0000-0000-00000000000b','11111111-1111-1111-1111-111111111111')$$, 'adding yourself to a restricted case');
reset role;
select pg_temp.as_user('55555555-5555-5555-5555-555555555555','aal2');
set role authenticated;
select count(*) = 2 as auditor_sees_restricted from public.cases;
reset role;
select pg_temp.as_user('66666666-6666-6666-6666-666666666666','aal2');
set role authenticated;
insert into public.case_members (case_id, user_id) values ('c0000000-0000-0000-0000-00000000000b','11111111-1111-1111-1111-111111111111');
select pg_temp.expect_error($$insert into public.case_members (case_id, user_id) values ('c0000000-0000-0000-0000-00000000000b','33333333-3333-3333-3333-333333333333')$$, 'adding someone from another organization');
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select count(*) = 2 as added_member_sees_restricted from public.cases;
reset role;

-- 7. Upload completes, the worker verifies the stored file, and access is then recorded.
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select pg_temp.expect_error($$select public.complete_evidence_upload(id) from public.evidence_items$$, 'someone else completing the upload');
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select public.complete_evidence_upload(id) from public.evidence_items where case_id = 'c0000000-0000-0000-0000-00000000000a';
select status = 'verifying' as upload_received from public.evidence_items where case_id = 'c0000000-0000-0000-0000-00000000000a';
select pg_temp.expect_error($$select public.complete_evidence_upload(id) from public.evidence_items$$, 'completing twice');
select pg_temp.expect_error($$select * from worker.claim_integrity_job()$$, 'client claiming worker jobs');
select pg_temp.expect_error($$select * from private.integrity_jobs$$, 'client reading the job queue');
reset role;

select set_config('request.jwt.claims', '', false);
set role integrity_worker;
create temp table job as select * from worker.claim_integrity_job();
select count(*) = 1 and bool_and(expected_sha256 = repeat('a',64) and expected_size = 1048576 and attempts = 1) as worker_claimed from job;
select count(*) = 0 as job_not_claimed_twice from worker.claim_integrity_job();
select worker.record_integrity_result((select job_id from job), repeat('a',64), 1048576, 'v-001') = 'verified' as worker_verified;
reset role;
select status = 'verified' and verified_sha256 = repeat('a',64) and storage_version_id = 'v-001' and verified_at is not null as evidence_verified
from public.evidence_items where case_id = 'c0000000-0000-0000-0000-00000000000a';
select actor_id is null and actor_label = 'system:integrity-worker' and action = 'HASH_VERIFIED' as verification_attributed_to_worker
from public.custody_events order by sequence desc limit 1;
select count(*) = 1 as audit_names_worker from public.audit_log where actor_label = 'system:integrity-worker' and target_table = 'evidence_items' and action = 'UPDATE';

select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select pg_temp.expect_error($$select public.record_evidence_access(id, 'DOWNLOAD') from public.evidence_items$$, 'download without a reason');
select pg_temp.expect_error($$select public.record_evidence_access(id, 'SEAL', 'because') from public.evidence_items$$, 'access with a non-access action');
select r.storage_key like 'org/%/original' and r.storage_version_id = 'v-001' and r.sha256 = repeat('a',64) as download_authorized
from public.evidence_items e, public.record_evidence_access(e.id, 'DOWNLOAD', 'Crown disclosure request 24-001') r;
select action = 'DOWNLOAD' and note = 'Crown disclosure request 24-001' and actor_id = '22222222-2222-2222-2222-222222222222' as download_recorded
from public.custody_events order by chain_index desc limit 1;
reset role;

-- 8. A stored file that differs from what the device sent is flagged, never hidden.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
create temp table second as select * from public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a', 'Scene photo 3', 'IMG_0003.jpg', 'image/jpeg', 2048, repeat('d', 64), 'image');
select public.complete_evidence_upload(evidence_id) from second;
reset role;
set role integrity_worker;
create temp table job2 as select * from worker.claim_integrity_job();
select worker.record_integrity_result((select job_id from job2), repeat('e',64), 2048, 'v-002') = 'mismatch' as mismatch_detected;
reset role;
select status = 'mismatch' and verified_sha256 = repeat('e',64) as evidence_flagged
from public.evidence_items where id = (select evidence_id from second);
select action = 'HASH_MISMATCH' and note like '%' || repeat('d',64) || '%' || repeat('e',64) || '%' as mismatch_in_custody
from public.custody_events where evidence_id = (select evidence_id from second) order by chain_index desc limit 1;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select pg_temp.expect_error($$select public.record_evidence_access(evidence_id, 'VIEW') from second$$, 'opening a mismatched file');
reset role;

-- 9. An unreadable file is retried, then marked failed after the last attempt.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
create temp table third as select * from public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a', '911 call audio', 'call.wav', 'audio/wav', 4096, repeat('f', 64), 'audio');
select public.complete_evidence_upload(evidence_id) from third;
reset role;
set role integrity_worker;
select worker.record_integrity_result((select job_id from worker.claim_integrity_job()), null, null, null, 'NoSuchKey', 2) = 'verifying' as first_failure_retried;
select worker.record_integrity_result((select job_id from worker.claim_integrity_job()), null, null, null, 'NoSuchKey', 2) = 'failed' as final_failure_recorded;
reset role;
select action = 'VERIFICATION_FAILED' and actor_label = 'system:integrity-worker' as failure_in_custody
from public.custody_events where evidence_id = (select evidence_id from third) order by chain_index desc limit 1;

-- 9b. The API's immediate check claims exactly the job for one item, and can hand it back.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
create temp table fifth as select * from public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a', 'Dash camera', 'dash.mp4', 'video/mp4', 99, repeat('9', 64), 'video');
create temp table sixth as select * from public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a', 'Second dash camera', 'dash2.mp4', 'video/mp4', 98, repeat('8', 64), 'video');
select public.complete_evidence_upload(evidence_id) from fifth;
select public.complete_evidence_upload(evidence_id) from sixth;
select pg_temp.expect_error($$select * from worker.claim_integrity_job_for((select evidence_id from sixth))$$, 'client claiming a specific job');
select evidence_id as ev6 from sixth \gset
reset role;
set role integrity_worker;
create temp table job6 as select * from worker.claim_integrity_job_for(:'ev6');
select count(*) = 1 and bool_and(evidence_id = :'ev6') as claimed_the_right_job from job6;
select count(*) = 0 as specific_job_not_claimed_twice from worker.claim_integrity_job_for(:'ev6');
select worker.release_integrity_job((select job_id from job6));
select attempts = 1 as release_does_not_count_an_attempt from worker.claim_integrity_job_for(:'ev6');
reset role;

-- 10. Cancelled uploads.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
create temp table fourth as select * from public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a', 'Wrong file', 'notes.pdf', 'application/pdf', 10, repeat('0', 64), 'document');
select public.cancel_evidence_upload(evidence_id, 'Picked the wrong file') from fourth;
select status = 'cancelled' as upload_cancelled from public.evidence_items where id = (select evidence_id from fourth);
reset role;

-- 11. Custody hashes are recomputable from the stored row alone, in any session time zone,
--     and every chain is contiguous and linked.
set timezone = 'America/Toronto';
select bool_and(hash_signature = encode(extensions.digest(
         private.custody_hash_input_v2(prev_hash, evidence_id, chain_index, actor_id, actor_label, action::text, note, file_sha256, created_at), 'sha256'), 'hex'))
       as v2_hashes_recompute
from public.custody_events where hash_version = 2;
reset timezone;
select bool_and(ok) as chains_linked from (
  select (chain_index = 0 and prev_hash is null)
      or prev_hash = lag(hash_signature) over (partition by evidence_id order by chain_index) as ok,
         chain_index = row_number() over (partition by evidence_id order by chain_index) - 1 as contiguous
  from public.custody_events) x where contiguous;

-- 12. Custody events always need an attributable actor, and clients cannot claim to be a service.
select set_config('request.jwt.claims', '{}', false);
select pg_temp.expect_error($$insert into public.custody_events (evidence_id, org_id, action, hash_signature) select id, org_id, 'VIEW', 'x' from public.evidence_items limit 1$$, 'custody event without an actor');
set role authenticated;
select set_config('openpinna.system_actor', 'integrity-worker', false);
select pg_temp.expect_error(format($f$insert into public.custody_events (evidence_id, org_id, action, hash_signature) values (%L,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','VIEW','x')$f$, :'ev1'), 'client posing as the worker');
select set_config('openpinna.system_actor', '', false);
reset role;

-- 13. The audit log is hash-chained, verifiable by auditors, and tampering is detected.
select pg_temp.as_user('55555555-5555-5555-5555-555555555555','aal2');
set role authenticated;
select rows_checked > 10 and intact as audit_chain_intact from public.verify_audit_chain('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
select count(*) filter (where target_table = 'cases') >= 2 and count(*) filter (where details is not null) = count(*) as audit_has_details
from public.audit_log;
reset role;
update public.audit_log set details = '{"forged": true}'::jsonb
where id = (select id from public.audit_log where org_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' order by chain_index limit 1 offset 3);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select not intact and first_bad_index = 3 as audit_tamper_detected from public.verify_audit_chain('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
reset role;

-- 14. Anonymous visitors cannot touch anything.
select set_config('request.jwt.claims', '{}', false);
set role anon;
select pg_temp.expect_error($$insert into public.inquiries (name,email,message) values ('x','x@y.zz','hi')$$, 'anon inquiry insert');
select pg_temp.expect_error($$select * from public.evidence_items$$, 'anon evidence read');
select pg_temp.expect_error($$select * from public.cases$$, 'anon case read');
select pg_temp.expect_error($$select public.begin_evidence_upload('c0000000-0000-0000-0000-00000000000a','x','x.bin','application/octet-stream',1,repeat('c',64))$$, 'anon upload');
reset role;

-- 15. Colleagues' names are visible with MFA; other organizations' are not.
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

-- 16. Nothing in the public schema is open to anonymous visitors, and signed-in members cannot
--     update or delete evidence, custody or audit rows at the privilege level (not only by policy).
select count(*) = 0 as anon_has_no_table_privileges
from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public';
select count(*) = 0 as anon_runs_no_public_functions
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute');
select not has_table_privilege('authenticated', 'public.custody_events', 'update')
   and not has_table_privilege('authenticated', 'public.custody_events', 'delete')
   and not has_table_privilege('authenticated', 'public.audit_log', 'insert')
   and not has_table_privilege('authenticated', 'public.evidence_items', 'insert')
   and not has_table_privilege('authenticated', 'public.cases', 'delete')
   and not has_column_privilege('authenticated', 'public.cases', 'org_id', 'update')
   and not has_column_privilege('authenticated', 'public.evidence_items', 'storage_path', 'select')
   as member_privileges_minimal;

-- 17. Policies were changed in place: the expected set, and the old insert policy refuses every row.
select array_agg(tablename || ': ' || policyname order by tablename, policyname) = array[
    'custody_events: members read custody of evidence they can access',
    'custody_events: members record views, notes and tags',
    'evidence_items: members read evidence they can access',
    'evidence_items: no direct evidence inserts']
  as evidence_policies_expected
from pg_policies where schemaname = 'public' and tablename in ('evidence_items', 'custody_events');
select with_check = 'false' as old_insert_policy_refuses_all
from pg_policies where schemaname = 'public' and policyname = 'no direct evidence inserts';

select 'ALL CHECKS COMPLETED' as result;
