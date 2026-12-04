-- Upgrade test, part 2: after the 20261205 migrations, legacy rows keep their v1 hashes,
-- get chain indexes, and new events continue the same chain with v2 hashes.
\set ON_ERROR_STOP 1
select count(*) = 2 and bool_and(hash_version = 1) and array_agg(chain_index order by sequence) = '{0,1}' as legacy_indexed
from public.custody_events;
select bool_and(hash_signature = encode(extensions.digest(
  private.custody_hash_input(prev_hash, evidence_id, actor_id, action::text, note, created_at), 'sha256'), 'hex')) as legacy_hashes_unchanged
from public.custody_events where hash_version = 1;
select status = 'uploading' as legacy_item_has_status from public.evidence_items;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2","role":"authenticated"}', false);
set role authenticated;
insert into public.custody_events (evidence_id, org_id, action, hash_signature) values
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','VIEW','x');
reset role;
select chain_index = 2 and hash_version = 2 and prev_hash = (select hash_signature from public.custody_events where chain_index = 1)
  as chain_continues from public.custody_events order by sequence desc limit 1;
select bool_and(chain_index is not null and row_hash ~ '^[0-9a-f]{64}$') as legacy_audit_chained from public.audit_log;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2","role":"authenticated"}', false);
update public.memberships set role = 'admin';
set role authenticated;
select intact as upgraded_audit_chain_intact from public.verify_audit_chain('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
reset role;
select 'ALL CHECKS COMPLETED' as result;
