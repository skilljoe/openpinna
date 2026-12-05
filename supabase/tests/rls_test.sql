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


-- 18. Retention schedules: admins define them, case managers assign them, the clock starts at closure.
insert into auth.users (id, email) values ('77777777-7777-7777-7777-777777777777','admin2@a.test');
insert into public.memberships values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','77777777-7777-7777-7777-777777777777','admin');
grant execute on function pg_temp.expect_error(text, text) to evidence_service;
select evidence_id as ev2 from second \gset
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
insert into public.retention_policies (id, org_id, name, offence_category, retention_days, basis) values
 ('d0000000-0000-0000-0000-000000000001','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Summary offences: 30 days','Summary conviction',30,'Test schedule'),
 ('d0000000-0000-0000-0000-000000000002','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','Homicide: keep','Homicide',null,'Kept indefinitely');
select pg_temp.expect_error($$update public.retention_policies set retention_days = 1$$, 'changing a policy length');
update public.retention_policies set basis = 'Records schedule 4.2' where id = 'd0000000-0000-0000-0000-000000000001';
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select count(*) = 2 as members_read_policies from public.retention_policies;
select pg_temp.expect_error($$insert into public.retention_policies (org_id, name, offence_category, retention_days) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','x','x',1)$$, 'investigator adds a policy');
select pg_temp.expect_error($$update public.cases set retention_policy_id = 'd0000000-0000-0000-0000-000000000001'$$, 'setting retention by direct update');
select public.set_case_retention('c0000000-0000-0000-0000-00000000000a', 'd0000000-0000-0000-0000-000000000001');
select retention_policy_id = 'd0000000-0000-0000-0000-000000000001' and closed_at is null as retention_assigned
from public.cases where id = 'c0000000-0000-0000-0000-00000000000a';
select retain_until is null and disposal_blocker like '%no retention end date%' as open_case_has_no_end
from public.retention_status('c0000000-0000-0000-0000-00000000000a') where evidence_id = :'ev1';
reset role;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select pg_temp.expect_error($$select public.set_case_retention('c0000000-0000-0000-0000-00000000000a', null)$$, 'viewer changes retention');
reset role;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333','aal2');
set role authenticated;
select count(*) = 0 as cross_org_policies_hidden from public.retention_policies;
select count(*) = 0 as cross_org_retention_status_empty from public.retention_status('c0000000-0000-0000-0000-00000000000a');
reset role;

-- 19. Disclosure: verified items only, a secret link whose hash alone is stored, every access logged.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select pg_temp.expect_error(format($f$select * from public.create_disclosure_package('c0000000-0000-0000-0000-00000000000a','Pkg','Crown',null,null,'Crown disclosure',now()+interval '7 days',array[%L::uuid, (select evidence_id from second)])$f$, :'ev1'), 'disclosing a mismatched item');
select pg_temp.expect_error(format($f$select * from public.create_disclosure_package('c0000000-0000-0000-0000-00000000000a','Pkg','Crown',null,null,'Crown disclosure',now()+interval '120 days',array[%L::uuid])$f$, :'ev1'), 'disclosure link longer than 90 days');
select pg_temp.expect_error(format($f$select * from public.create_disclosure_package('c0000000-0000-0000-0000-00000000000a','Pkg','Crown',null,'not-an-email','Crown disclosure',now()+interval '7 days',array[%L::uuid])$f$, :'ev1'), 'bad recipient email');
select package_id as pkg, token as tok from public.create_disclosure_package('c0000000-0000-0000-0000-00000000000a',
  'Initial disclosure', 'J. Smith', 'Crown Attorney''s Office', 'jsmith@crown.test', 'Crown disclosure, R. v. Doe', now() + interval '7 days', array[:'ev1'::uuid]) \gset
select length(:'tok') = 43 as token_is_256_bits;
select action = 'DISCLOSED' and note like 'Disclosed in package ' || :'pkg' || '%' and note not like '%Smith%' as disclosure_in_custody
from public.custody_events where evidence_id = :'ev1' order by chain_index desc limit 1;
select count(*) = 1 as package_visible from public.disclosure_packages;
select pg_temp.expect_error($$select token_hash from public.disclosure_packages$$, 'reading the token hash');
reset role;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select pg_temp.expect_error(format($f$select * from public.create_disclosure_package('c0000000-0000-0000-0000-00000000000a','Pkg','Crown',null,null,'Crown disclosure',now()+interval '7 days',array[%L::uuid])$f$, :'ev1'), 'viewer discloses');
select pg_temp.expect_error(format('select worker.disclosure_open(%L, null, null)', :'tok'), 'member calls the recipient service');
reset role;
select set_config('request.jwt.claims', '', false);
set role anon;
select pg_temp.expect_error(format('select worker.disclosure_open(%L, null, null)', :'tok'), 'anon calls the recipient service');
reset role;
set role evidence_service;
select (worker.disclosure_open(:'tok', '203.0.113.7', 'Test browser')) -> 'items' -> 0 ->> 'sha256' = repeat('a',64) as recipient_sees_items;
select pg_temp.expect_error($$select worker.disclosure_open('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', null, null)$$, 'a guessed link');
select pg_temp.expect_error(format('select * from worker.disclosure_file(%L, %L, %L, null, null)', :'tok', :'ev2', 'VIEW'), 'a file outside the package');
select storage_key like 'org/%/original' and storage_version_id = 'v-001' and recipient_name = 'J. Smith' as recipient_gets_file
from worker.disclosure_file(:'tok', :'ev1', 'DOWNLOAD', '203.0.113.7', 'Test browser');
select jsonb_array_length((worker.disclosure_manifest(:'tok', null, null)) -> 'items' -> 0 -> 'custody') > 3 as recipient_manifest_has_chain;
reset role;
select actor_id is null and actor_label = 'system:disclosure-portal' and action = 'DISCLOSURE_OPENED' and note like 'Downloaded by the recipient%' as recipient_download_in_custody
from public.custody_events where evidence_id = :'ev1' order by chain_index desc limit 1;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select count(*) = 3 and count(*) filter (where action = 'downloaded' and ip = '203.0.113.7') = 1 as access_logged
from public.disclosure_access_log where package_id = :'pkg';
reset role;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333','aal2');
set role authenticated;
select count(*) = 0 as cross_org_disclosures_hidden from public.disclosure_packages;
select count(*) = 0 as cross_org_access_log_hidden from public.disclosure_access_log;
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select public.revoke_disclosure_package(:'pkg', 'Sent to the wrong office');
select action = 'DISCLOSURE_REVOKED' as revocation_in_custody from public.custody_events where evidence_id = :'ev1' order by chain_index desc limit 1;
reset role;
set role evidence_service;
select pg_temp.expect_error(format('select worker.disclosure_open(%L, null, null)', :'tok'), 'a revoked link');
reset role;

-- 20. Verification manifests for members.
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select pg_temp.expect_error($$select public.evidence_manifest('c0000000-0000-0000-0000-00000000000a')$$, 'viewer exports a manifest');
reset role;
select pg_temp.as_user('55555555-5555-5555-5555-555555555555','aal2');
set role authenticated;
select m ->> 'format' = 'openpinna-manifest/1' and jsonb_array_length(m -> 'items') = 2
   and (m -> 'items' -> 0 -> 'custody' -> -1 ->> 'action') = 'EXPORT' as manifest_built_and_export_recorded
from (select public.evidence_manifest('c0000000-0000-0000-0000-00000000000a') as m) x;
reset role;

-- 21. Legal holds: block disposal in the database and queue the storage's own legal hold.
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select pg_temp.expect_error($$select public.place_legal_hold('c0000000-0000-0000-0000-00000000000a', null, 'Litigation pending')$$, 'viewer places a hold');
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select pg_temp.expect_error($$select public.place_legal_hold('c0000000-0000-0000-0000-00000000000a', null, 'x')$$, 'hold without a reason');
select public.place_legal_hold('c0000000-0000-0000-0000-00000000000a', null, 'Civil claim filed', 'Court file CV-26-1234') as hold1 \gset
select count(*) filter (where action = 'HOLD_PLACED') >= 6 as hold_in_every_item_custody from public.custody_events;
select bool_and(on_hold) as items_on_hold from public.retention_status('c0000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error(format('select public.release_legal_hold(%L, %L)', :'hold1', 'Claim settled'), 'investigator releases a hold');
reset role;
set role evidence_service;
select count(*) filter (where evidence_id in (:'ev1', :'ev2')) = 2 and bool_and(want_hold) as storage_queue_has_stored_files from worker.storage_hold_queue();
select worker.record_storage_hold(:'ev1', true);
select worker.record_storage_hold(:'ev2', null, 'Storage does not support legal holds');
select count(*) filter (where evidence_id in (:'ev1', :'ev2')) = 0 as queue_waits_after_error from worker.storage_hold_queue();
reset role;
select storage_hold_applied as storage_hold_recorded from public.evidence_items where id = :'ev1';
select actor_label = 'system:storage-service' and note like 'Storage legal hold switched on%' as storage_hold_in_custody
from public.custody_events where evidence_id = :'ev1' order by chain_index desc limit 1;
-- Backdate the closure so retention has run out (the closure trigger would otherwise keep the date).
alter table public.cases disable trigger cases_closure;
update public.cases set status = 'closed', closed_at = now() - interval '40 days' where id = 'c0000000-0000-0000-0000-00000000000a';
alter table public.cases enable trigger cases_closure;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select pg_temp.expect_error(format('select public.request_disposition(%L, %L)', :'ev1', 'Retention ended'), 'disposal under a legal hold');
select pg_temp.expect_error(format('select public.release_legal_hold(%L, %L)', :'hold1', 'no'), 'release without a reason');
select public.release_legal_hold(:'hold1', 'Claim settled, notice received');
select bool_and(not on_hold) as hold_released from public.retention_status('c0000000-0000-0000-0000-00000000000a');
reset role;
set role evidence_service;
select bool_and(not want_hold) and count(*) filter (where evidence_id = :'ev1') = 1 as storage_release_queued from worker.storage_hold_queue() where evidence_id = :'ev1';
select worker.record_storage_hold(:'ev1', false);
reset role;

-- 22. Disposal: an admin asks, two other admins or auditors approve, then storage confirms.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select pg_temp.expect_error(format('select public.request_disposition(%L, %L)', :'ev1', 'Retention ended'), 'investigator asks for disposal');
reset role;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select retain_until < now() and disposal_blocker is null as retention_has_run_out
from public.retention_status('c0000000-0000-0000-0000-00000000000a') where evidence_id = :'ev1';
select public.request_disposition(:'ev1', 'Retention period under schedule 4.2 has ended') as req1 \gset
select pg_temp.expect_error(format('select public.request_disposition(%L, %L)', :'ev1', 'Again please'), 'a second open request');
select pg_temp.expect_error(format('select public.decide_disposition(%L, true)', :'req1'), 'requester approves');
select pg_temp.expect_error(format('select public.authorize_disposal(%L)', :'req1'), 'carrying out an unapproved disposal');
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select pg_temp.expect_error(format('select public.decide_disposition(%L, true)', :'req1'), 'investigator approves');
reset role;
select pg_temp.as_user('55555555-5555-5555-5555-555555555555','aal2');
set role authenticated;
select public.decide_disposition(:'req1', true, 'Checked the schedule') = 'pending' as first_approval_pending;
select pg_temp.expect_error(format('select public.decide_disposition(%L, true)', :'req1'), 'approving twice');
reset role;
select pg_temp.as_user('77777777-7777-7777-7777-777777777777','aal2');
set role authenticated;
select public.decide_disposition(:'req1', true) = 'approved' as second_approval_approves;
reset role;
set role evidence_service;
select pg_temp.expect_error(format('select * from worker.disposal_target(%L)', :'req1'), 'storage deletes before an admin starts it');
reset role;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select public.authorize_disposal(:'req1');
reset role;
set role evidence_service;
select storage_key like 'org/%/original' and storage_version_id = 'v-001' and blocker is null as disposal_target_given from worker.disposal_target(:'req1');
select worker.record_disposal(:'req1', 'AccessDenied: object is locked') = 'approved' as failed_delete_recorded;
reset role;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select public.authorize_disposal(:'req1');
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111','aal2');
set role authenticated;
select public.place_legal_hold(null, :'ev1', 'Late preservation request') as hold2 \gset
reset role;
set role evidence_service;
select storage_key is null and blocker like '%legal hold%' as late_hold_stops_deletion from worker.disposal_target(:'req1');
reset role;
select status = 'approved' and last_error like '%legal hold%' as request_back_to_approved from public.disposition_requests where id = :'req1';
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select public.release_legal_hold(:'hold2', 'Preservation request withdrawn');
reset role;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select public.authorize_disposal(:'req1');
reset role;
set role evidence_service;
select count(*) = 1 as target_given_again from worker.disposal_target(:'req1');
select worker.record_disposal(:'req1') = 'disposed' as disposal_recorded;
reset role;
select status = 'disposed' as item_disposed from public.evidence_items where id = :'ev1';
select action = 'DISPOSED' and actor_label = 'system:storage-service'
   and note like '%55555555-5555-5555-5555-555555555555, 77777777-7777-7777-7777-777777777777%' as disposal_names_approvers
from public.custody_events where evidence_id = :'ev1' order by chain_index desc limit 1;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222','aal2');
set role authenticated;
select pg_temp.expect_error(format('select public.record_evidence_access(%L, %L, %L)', :'ev1', 'DOWNLOAD', 'After disposal'), 'opening a disposed file');
select count(*) >= 1 as disposed_record_still_visible from public.evidence_items where id = :'ev1';
reset role;

-- 22b. A rejection needs a reason and ends the request.
select pg_temp.as_user('44444444-4444-4444-4444-444444444444','aal2');
set role authenticated;
select public.request_disposition(:'ev2', 'Mismatched copy, retention ended') as req2 \gset
reset role;
select pg_temp.as_user('55555555-5555-5555-5555-555555555555','aal2');
set role authenticated;
select pg_temp.expect_error(format('select public.decide_disposition(%L, false)', :'req2'), 'rejection without a reason');
select public.decide_disposition(:'req2', false, 'Defence asked to examine the mismatch') = 'rejected' as rejection_recorded;
reset role;

-- 23. Everything still chains: custody hashes recompute and every chain is contiguous.
select bool_and(hash_signature = encode(extensions.digest(
         private.custody_hash_input_v2(prev_hash, evidence_id, chain_index, actor_id, actor_label, action::text, note, file_sha256, created_at), 'sha256'), 'hex'))
       as phase2_hashes_recompute
from public.custody_events where hash_version = 2;
select bool_and(ok and contiguous) as phase2_chains_linked from (
  select (chain_index = 0 and prev_hash is null)
      or prev_hash = lag(hash_signature) over (partition by evidence_id order by chain_index) as ok,
         chain_index = row_number() over (partition by evidence_id order by chain_index) - 1 as contiguous
  from public.custody_events) x;
select not has_table_privilege('authenticated', 'public.legal_holds', 'insert')
   and not has_table_privilege('authenticated', 'public.disposition_requests', 'insert')
   and not has_table_privilege('authenticated', 'public.disposition_approvals', 'insert')
   and not has_table_privilege('authenticated', 'public.disclosure_packages', 'insert')
   and not has_table_privilege('authenticated', 'public.disclosure_access_log', 'insert')
   and not has_column_privilege('authenticated', 'public.retention_policies', 'retention_days', 'update')
   and not has_column_privilege('authenticated', 'public.cases', 'retention_policy_id', 'update')
   as phase2_privileges_minimal;

select 'ALL CHECKS COMPLETED' as result;
