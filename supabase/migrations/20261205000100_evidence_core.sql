-- Evidence core, part 2 of 2: cases, ingest and verification, custody v2, tamper-evident audit log.
--
-- What this adds
--   * Cases. A case belongs to one organization. A restricted case is visible only to its
--     creator, the people added to it, and the organization's admins and auditors.
--   * Evidence ingest. Evidence rows are created only through begin_evidence_upload(), which
--     checks the caller's role and case access, and records the uploader's claimed SHA-256.
--     The file goes straight from the browser to object storage. complete_evidence_upload()
--     queues an integrity job; the integrity worker (services/integrity-worker) re-hashes the
--     stored object and records VERIFIED or MISMATCH. A claimed hash is never trusted alone.
--   * Custody v2. Each event now records the file hash at that moment, can be attributed to a
--     named system service (the worker) instead of a person, and carries a per-item
--     chain_index assigned under the item's lock, so concurrent writers can never make a
--     valid chain look broken. Version 1 events keep their original hash and stay verifiable.
--   * Audit log v2. Every audit row is hash-chained per organization, records what changed,
--     and can be checked by auditors with verify_audit_chain().
--   * Access to file contents. record_evidence_access() is the only way to get the storage
--     location of a file. It requires a stated reason for downloads and writes the VIEW or
--     DOWNLOAD custody event before the API issues a short-lived link.
--
-- Client roles still cannot UPDATE or DELETE custody or audit rows.

-- Cases ---------------------------------------------------------------------

create table public.cases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  case_number text not null check (length(case_number) between 1 and 64),
  title text not null check (length(title) between 1 and 300),
  description text check (length(description) <= 5000),
  status public.case_status not null default 'open',
  restricted boolean not null default false,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, case_number)
);
create index cases_org_created_idx on public.cases(org_id, created_at desc);
create index cases_created_by_idx on public.cases(created_by);

create table public.case_members (
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete restrict,
  added_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  primary key (case_id, user_id)
);
create index case_members_user_idx on public.case_members(user_id);
create index case_members_org_idx on public.case_members(org_id);

-- A case member must belong to the case's organization.
create or replace function private.check_case_member()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  select c.org_id into new.org_id from public.cases c where c.id = new.case_id;
  if not exists (select 1 from public.memberships m where m.org_id = new.org_id and m.user_id = new.user_id) then
    raise exception 'that person is not a member of this organization' using errcode = 'check_violation';
  end if;
  new.added_by := (select auth.uid());
  new.created_at := now();
  return new;
end;
$$;
create trigger case_members_check before insert on public.case_members
for each row execute function private.check_case_member();

create or replace function private.touch_updated_at()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger cases_touch before update on public.cases
for each row execute function private.touch_updated_at();

-- Who may open a case: MFA-verified members of its organization, and for a restricted case
-- only its creator, the people added to it, admins and auditors.
create or replace function private.can_access_case(p_case uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select (select private.mfa_verified())
      and exists (select 1 from public.memberships m where m.org_id = c.org_id and m.user_id = (select auth.uid()))
      and (
        not c.restricted
        or c.created_by = (select auth.uid())
        or exists (select 1 from public.case_members cm where cm.case_id = c.id and cm.user_id = (select auth.uid()))
        or exists (select 1 from public.memberships m where m.org_id = c.org_id and m.user_id = (select auth.uid())
                     and m.role in ('admin', 'auditor'))
      )
    from public.cases c where c.id = p_case
  ), false);
$$;

-- Who may manage a case (edit it, add or remove people): its organization's admins, and
-- investigators who can open it.
create or replace function private.can_manage_case(p_case uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select (select private.can_access_case(c.id))
      and (select private.has_role(c.org_id, array['investigator', 'admin']::public.member_role[]))
    from public.cases c where c.id = p_case
  ), false);
$$;

revoke all on function private.check_case_member() from public;
revoke all on function private.can_access_case(uuid) from public;
revoke all on function private.can_manage_case(uuid) from public;
grant execute on function private.can_access_case(uuid) to authenticated;
grant execute on function private.can_manage_case(uuid) to authenticated;

-- Evidence items: ingest and verification state ----------------------------

alter table public.evidence_items
  add column case_id uuid references public.cases(id) on delete restrict,
  add column kind public.evidence_kind not null default 'other',
  add column original_filename text check (length(original_filename) between 1 and 255),
  add column mime_type text check (length(mime_type) <= 255),
  add column size_bytes bigint check (size_bytes > 0),
  add column captured_at timestamptz,
  add column source_device text check (length(source_device) <= 200),
  add column status public.evidence_status not null default 'uploading',
  add column verified_sha256 text check (verified_sha256 ~ '^[0-9a-f]{64}$'),
  add column verified_at timestamptz,
  add column storage_bucket text,
  add column storage_version_id text,
  add column updated_at timestamptz not null default now();

comment on column public.evidence_items.sha256 is 'SHA-256 claimed by the uploader''s device. Trusted only once verified_sha256 matches.';
comment on column public.evidence_items.verified_sha256 is 'SHA-256 computed by the integrity worker from the stored object.';
comment on column public.evidence_items.storage_path is 'Object key in storage_bucket. Never exposed to clients; files are reached through record_evidence_access().';

create index evidence_items_case_idx on public.evidence_items(case_id, created_at desc);
create index evidence_items_created_by_idx on public.evidence_items(created_by);
create index evidence_items_status_idx on public.evidence_items(org_id, status);

create trigger evidence_items_touch before update on public.evidence_items
for each row execute function private.touch_updated_at();

create or replace function private.can_access_evidence(p_evidence uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select case
      when e.case_id is null then (select private.mfa_verified()) and (select private.is_member(e.org_id))
      else (select private.can_access_case(e.case_id))
    end
    from public.evidence_items e where e.id = p_evidence
  ), false);
$$;
revoke all on function private.can_access_evidence(uuid) from public;
grant execute on function private.can_access_evidence(uuid) to authenticated;

-- Evidence rows are created and changed only by the functions below, never directly.
revoke insert, update, delete on public.evidence_items from authenticated;
-- Policies are changed in place (alter, not drop and re-create) so a table is never
-- left without one mid-migration. The old insert policy now refuses every row, which
-- backs up the revoked insert privilege.
alter policy "investigators add evidence with MFA" on public.evidence_items
  rename to "no direct evidence inserts";
alter policy "no direct evidence inserts" on public.evidence_items
  with check (false);
alter policy "members read evidence with MFA" on public.evidence_items
  rename to "members read evidence they can access";
alter policy "members read evidence they can access" on public.evidence_items
  using ( (select private.can_access_evidence(id)) );

-- Integrity jobs: the queue the integrity worker drains ----------------------

create table private.integrity_jobs (
  id uuid primary key default gen_random_uuid(),
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts int not null default 0,
  last_error text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index integrity_jobs_ready_idx on private.integrity_jobs(created_at) where status in ('queued', 'running');
create index integrity_jobs_evidence_idx on private.integrity_jobs(evidence_id);
revoke all on private.integrity_jobs from public, anon, authenticated;

-- Custody v2 -------------------------------------------------------------------

alter table public.custody_events alter column actor_id drop not null;
alter table public.custody_events
  add column actor_label text check (actor_label ~ '^system:[a-z0-9-]{1,60}$'),
  add column file_sha256 text check (file_sha256 ~ '^[0-9a-f]{64}$'),
  add column chain_index int,
  add column hash_version smallint not null default 1;
alter table public.custody_events alter column hash_version set default 2;

-- Number existing events in their recorded order so every chain has an index.
update public.custody_events c set chain_index = n.idx
from (select sequence, row_number() over (partition by evidence_id order by sequence) - 1 as idx
      from public.custody_events) n
where n.sequence = c.sequence;
alter table public.custody_events alter column chain_index set not null;
alter table public.custody_events add constraint custody_events_chain_unique unique (evidence_id, chain_index);
-- Every event is attributable: to a signed-in person, or to a named OpenPinna service.
alter table public.custody_events add constraint custody_events_attributed
  check ((actor_id is not null) <> (actor_label is not null));

-- Free text is length-prefixed (bytes:text) so no choice of note can shift the fields after it.
create or replace function private.custody_hash_input_v2(
  p_prev text, p_evidence uuid, p_index int, p_actor uuid, p_label text, p_action text,
  p_note text, p_file_sha256 text, p_at timestamptz)
returns text
language sql immutable set search_path = ''
as $$
  select 'v2|' || coalesce(p_prev, '') || '|' || p_evidence::text || '|' || p_index::text
    || '|' || coalesce(p_actor::text, '') || '|' || coalesce(p_label, '') || '|' || p_action
    || '|' || octet_length(coalesce(p_note, ''))::text || ':' || coalesce(p_note, '')
    || '|' || coalesce(p_file_sha256, '') || '|'
    || to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;
revoke all on function private.custody_hash_input_v2(text, uuid, int, uuid, text, text, text, text, timestamptz) from public;

-- System services act through security-definer functions, never as a client role. A system
-- label is accepted only when there is no signed-in user, the insert is not running as a
-- client role, and the openpinna.system_actor setting is set (only worker.* functions set it).
create or replace function private.chain_custody_event()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_prev text;
  v_prev_index int;
  v_item_org uuid;
  v_uid uuid := (select auth.uid());
  v_system text := nullif(current_setting('openpinna.system_actor', true), '');
begin
  select e.org_id into v_item_org from public.evidence_items e where e.id = new.evidence_id;
  if v_item_org is null or v_item_org <> new.org_id then
    raise exception 'evidence item does not belong to this organization';
  end if;

  if v_uid is not null then
    new.actor_id := v_uid;
    new.actor_label := null;
  elsif v_system is not null and current_user not in ('anon', 'authenticated') then
    new.actor_id := null;
    new.actor_label := 'system:' || v_system;
  else
    raise exception 'custody events need a signed-in person or an OpenPinna service' using errcode = 'not_null_violation';
  end if;

  -- Serialize writers per evidence item so the chain cannot fork. The index is assigned
  -- under the lock, so it always follows the true order of the chain.
  perform pg_advisory_xact_lock(hashtext(new.evidence_id::text));

  select c.hash_signature, c.chain_index into v_prev, v_prev_index
  from public.custody_events c
  where c.evidence_id = new.evidence_id
  order by c.chain_index desc
  limit 1;

  new.chain_index := coalesce(v_prev_index + 1, 0);
  new.created_at := now();
  new.prev_hash := v_prev;
  new.hash_version := 2;
  if new.file_sha256 is null then
    select coalesce(e.verified_sha256, e.sha256) into new.file_sha256 from public.evidence_items e where e.id = new.evidence_id;
  end if;
  new.hash_signature := encode(
    extensions.digest(
      private.custody_hash_input_v2(v_prev, new.evidence_id, new.chain_index, new.actor_id, new.actor_label,
        new.action::text, new.note, new.file_sha256, new.created_at),
      'sha256'),
    'hex');
  return new;
end;
$$;

create index custody_events_chain_idx on public.custody_events(evidence_id, chain_index);

alter policy "members read custody with MFA" on public.custody_events
  rename to "members read custody of evidence they can access";
alter policy "members read custody of evidence they can access" on public.custody_events
  using ( (select private.can_access_evidence(evidence_id)) );

-- Clients may record only a view, a note or a tag change directly. Ingest, verification,
-- downloads and every other action go through the functions below.
alter policy "members record custody with MFA" on public.custody_events
  rename to "members record views, notes and tags";
alter policy "members record views, notes and tags" on public.custody_events
with check (
  (select private.can_access_evidence(evidence_id))
  and (
    action = 'VIEW'
    or (action in ('NOTE', 'TAG_UPDATE')
        and (select private.has_role(org_id, array['investigator', 'auditor', 'admin']::public.member_role[])))
  )
);

-- Audit log v2: hash-chained per organization ----------------------------------

alter table public.audit_log
  add column actor_label text,
  add column details jsonb,
  add column chain_index bigint,
  add column prev_hash text,
  add column row_hash text;

create or replace function private.audit_hash_input(
  p_prev text, p_org uuid, p_index bigint, p_actor uuid, p_label text, p_action text,
  p_table text, p_target text, p_details jsonb, p_at timestamptz)
returns text
language sql immutable set search_path = ''
as $$
  select 'a1|' || coalesce(p_prev, '') || '|' || coalesce(p_org::text, '') || '|' || p_index::text
    || '|' || coalesce(p_actor::text, '') || '|' || coalesce(p_label, '') || '|' || p_action
    || '|' || p_table || '|' || coalesce(p_target, '')
    || '|' || octet_length(coalesce(p_details::text, ''))::text || ':' || coalesce(p_details::text, '')
    || '|' || to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;
revoke all on function private.audit_hash_input(text, uuid, bigint, uuid, text, text, text, text, jsonb, timestamptz) from public;

create or replace function private.chain_audit_row()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_prev text;
  v_prev_index bigint;
begin
  perform pg_advisory_xact_lock(hashtext('audit:' || coalesce(new.org_id::text, 'global')));
  select a.row_hash, a.chain_index into v_prev, v_prev_index
  from public.audit_log a
  where a.org_id is not distinct from new.org_id and a.chain_index is not null
  order by a.chain_index desc
  limit 1;
  new.chain_index := coalesce(v_prev_index + 1, 0);
  new.created_at := now();
  new.prev_hash := v_prev;
  new.row_hash := encode(extensions.digest(private.audit_hash_input(
    v_prev, new.org_id, new.chain_index, new.actor_id, new.actor_label, new.action, new.target_table,
    new.target_id, new.details, new.created_at), 'sha256'), 'hex');
  return new;
end;
$$;
create trigger audit_log_chain before insert on public.audit_log
for each row execute function private.chain_audit_row();
create unique index audit_log_chain_idx on public.audit_log(coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid), chain_index);

-- Number rows written before this migration, then require an index on every row.
do $$
declare r record; v_prev text; v_org uuid; v_idx bigint := -1; v_first boolean := true;
begin
  for r in select * from public.audit_log order by org_id nulls first, id loop
    if v_first or r.org_id is distinct from v_org then v_prev := null; v_idx := -1; v_org := r.org_id; v_first := false; end if;
    v_idx := v_idx + 1;
    update public.audit_log set chain_index = v_idx, prev_hash = v_prev,
      row_hash = encode(extensions.digest(private.audit_hash_input(v_prev, r.org_id, v_idx, r.actor_id, r.actor_label,
        r.action, r.target_table, r.target_id, r.details, r.created_at), 'sha256'), 'hex')
    where id = r.id returning row_hash into v_prev;
  end loop;
end $$;
alter table public.audit_log alter column chain_index set not null;
alter table public.audit_log alter column row_hash set not null;

-- Records who did what and, for changes, which fields changed from what to what.
create or replace function private.write_audit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(coalesce(new, old));
  v_details jsonb;
  v_uid uuid := (select auth.uid());
  v_system text := nullif(current_setting('openpinna.system_actor', true), '');
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(n.key, jsonb_build_object('from', o.value, 'to', n.value))
      into v_details
    from jsonb_each(to_jsonb(new)) n
    join jsonb_each(to_jsonb(old)) o using (key)
    where n.value is distinct from o.value and n.key not in ('updated_at');
    if v_details is null then return new; end if;
  elsif tg_op = 'INSERT' then
    v_details := to_jsonb(new);
  else
    v_details := to_jsonb(old);
  end if;

  insert into public.audit_log (org_id, actor_id, actor_label, action, target_table, target_id, details)
  values (
    nullif(v_row ->> 'org_id', '')::uuid,
    v_uid,
    case when v_uid is null and v_system is not null then 'system:' || v_system end,
    tg_op,
    tg_table_name,
    coalesce(v_row ->> 'id', v_row ->> 'sequence', v_row ->> 'case_id' || ':' || (v_row ->> 'user_id'), v_row ->> 'user_id'),
    v_details
  );
  return coalesce(new, old);
end;
$$;

create trigger audit_cases after insert or update or delete on public.cases
for each row execute function private.write_audit();
create trigger audit_case_members after insert or update or delete on public.case_members
for each row execute function private.write_audit();
create trigger audit_organizations after insert or update or delete on public.organizations
for each row execute function private.write_audit();

-- Auditors and admins can check their organization's audit chain in the database.
create or replace function public.verify_audit_chain(p_org uuid)
returns table (rows_checked bigint, intact boolean, first_bad_index bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
  r record;
  v_prev text := null;
  v_expected bigint := 0;
  v_count bigint := 0;
begin
  if not ((select private.mfa_verified()) and (select private.has_role(p_org, array['auditor', 'admin']::public.member_role[]))) then
    raise exception 'only auditors and admins can verify the audit log' using errcode = 'insufficient_privilege';
  end if;
  for r in select * from public.audit_log a where a.org_id = p_org order by a.chain_index loop
    v_count := v_count + 1;
    if r.chain_index <> v_expected or r.prev_hash is distinct from v_prev
       or r.row_hash <> encode(extensions.digest(private.audit_hash_input(r.prev_hash, r.org_id, r.chain_index,
            r.actor_id, r.actor_label, r.action, r.target_table, r.target_id, r.details, r.created_at), 'sha256'), 'hex') then
      return query select v_count, false, r.chain_index;
      return;
    end if;
    v_prev := r.row_hash;
    v_expected := v_expected + 1;
  end loop;
  return query select v_count, true, null::bigint;
end;
$$;
revoke all on function public.verify_audit_chain(uuid) from public, anon;
grant execute on function public.verify_audit_chain(uuid) to authenticated;

-- Grants and policies for cases -----------------------------------------------

alter table public.cases enable row level security;
alter table public.case_members enable row level security;

-- Supabase grants every API role full access to new tables by default; start from nothing.
revoke all on public.cases, public.case_members from anon, authenticated;
grant select, insert on public.cases to authenticated;
grant update (title, description, status, restricted) on public.cases to authenticated;
grant select, insert, delete on public.case_members to authenticated;

create policy "members read cases they can access" on public.cases
for select to authenticated
using ( (select private.can_access_case(id)) );

create policy "investigators open cases" on public.cases
for insert to authenticated
with check (
  (select private.mfa_verified())
  and (select private.has_role(org_id, array['investigator', 'admin']::public.member_role[]))
  and created_by = (select auth.uid())
);

create policy "case managers edit cases" on public.cases
for update to authenticated
using ( (select private.can_manage_case(id)) )
with check ( (select private.can_manage_case(id)) );

create policy "people with case access see its members" on public.case_members
for select to authenticated
using ( (select private.can_access_case(case_id)) );

create policy "case managers add people" on public.case_members
for insert to authenticated
with check ( (select private.can_manage_case(case_id)) );

create policy "case managers remove people" on public.case_members
for delete to authenticated
using ( (select private.can_manage_case(case_id)) );

-- Server-side settings ------------------------------------------------------------
-- Where evidence files live is decided by the operator, never by the caller. Change it with
-- update private.settings set value = '<bucket>' where key = 'evidence_bucket';

create table private.settings (
  key text primary key,
  value text not null
);
revoke all on private.settings from public, anon, authenticated;
insert into private.settings (key, value) values ('evidence_bucket', 'evidence');

create or replace function private.setting(p_key text)
returns text
language sql stable security definer set search_path = ''
as $$
  select s.value from private.settings s where s.key = p_key;
$$;
revoke all on function private.setting(text) from public, anon, authenticated;

-- Storage location columns are not readable by clients; files are reached only through
-- upload_target() (the uploader, while uploading) and record_evidence_access().
revoke select on public.evidence_items from authenticated;
grant select (id, org_id, case_id, title, sha256, kind, original_filename, mime_type, size_bytes, captured_at,
  source_device, status, verified_sha256, verified_at, created_by, created_at, updated_at)
  on public.evidence_items to authenticated;

-- Ingest functions (called with the user's session) -----------------------------

create or replace function public.begin_evidence_upload(
  p_case uuid,
  p_title text,
  p_filename text,
  p_mime_type text,
  p_size_bytes bigint,
  p_sha256 text,
  p_kind public.evidence_kind default 'other',
  p_captured_at timestamptz default null,
  p_source_device text default null)
returns table (evidence_id uuid, org_id uuid, storage_key text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_case public.cases;
  v_id uuid := gen_random_uuid();
  v_key text;
begin
  select * into v_case from public.cases c where c.id = p_case;
  if v_case.id is null or not (select private.can_access_case(p_case))
     or not (select private.has_role(v_case.org_id, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot add evidence to this case' using errcode = 'insufficient_privilege';
  end if;
  if v_case.status <> 'open' then
    raise exception 'evidence can only be added to an open case' using errcode = 'check_violation';
  end if;
  if p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'sha256 must be 64 lowercase hex characters' using errcode = 'check_violation';
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 then
    raise exception 'size must be a positive number of bytes' using errcode = 'check_violation';
  end if;

  v_key := 'org/' || v_case.org_id || '/case/' || v_case.id || '/evidence/' || v_id || '/original';
  insert into public.evidence_items (id, org_id, case_id, title, sha256, kind, original_filename, mime_type,
    size_bytes, captured_at, source_device, status, storage_bucket, storage_path, created_by)
  values (v_id, v_case.org_id, v_case.id, p_title, p_sha256, p_kind, p_filename, p_mime_type,
    p_size_bytes, p_captured_at, p_source_device, 'uploading', private.setting('evidence_bucket'), v_key, (select auth.uid()));

  insert into public.custody_events (evidence_id, org_id, action, note, file_sha256, hash_signature)
  values (v_id, v_case.org_id, 'INGEST_STARTED',
    'Upload started: ' || p_filename || ' (' || p_size_bytes || ' bytes, ' || coalesce(p_mime_type, 'unknown type') || ')',
    p_sha256, 'server-computed');

  return query select v_id, v_case.org_id, v_key;
end;
$$;

-- Called by the API after storage confirms the whole file arrived.
create or replace function public.complete_evidence_upload(p_evidence uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence for update;
  if v_item.id is null or v_item.created_by <> (select auth.uid()) or not (select private.can_access_evidence(p_evidence)) then
    raise exception 'you cannot complete this upload' using errcode = 'insufficient_privilege';
  end if;
  if v_item.status <> 'uploading' then
    raise exception 'this upload is already %', v_item.status using errcode = 'check_violation';
  end if;
  update public.evidence_items set status = 'verifying' where id = p_evidence;
  insert into public.custody_events (evidence_id, org_id, action, note, file_sha256, hash_signature)
  values (p_evidence, v_item.org_id, 'UPLOAD_RECEIVED', 'Storage confirmed the upload; integrity check queued.', v_item.sha256, 'server-computed');
  insert into private.integrity_jobs (evidence_id) values (p_evidence);
  -- Wakes a listening integrity worker at once; workers also poll, so nothing depends on it.
  perform pg_notify('integrity_jobs', p_evidence::text);
end;
$$;

create or replace function public.cancel_evidence_upload(p_evidence uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence for update;
  if v_item.id is null or v_item.created_by <> (select auth.uid()) or not (select private.can_access_evidence(p_evidence)) then
    raise exception 'you cannot cancel this upload' using errcode = 'insufficient_privilege';
  end if;
  if v_item.status <> 'uploading' then
    raise exception 'only an unfinished upload can be cancelled' using errcode = 'check_violation';
  end if;
  update public.evidence_items set status = 'cancelled' where id = p_evidence;
  insert into public.custody_events (evidence_id, org_id, action, note, hash_signature)
  values (p_evidence, v_item.org_id, 'UPLOAD_CANCELLED', left(coalesce(nullif(trim(p_reason), ''), 'Cancelled by the uploader'), 2000), 'server-computed');
end;
$$;

-- Where the uploader's file parts go, while the upload is still open. Used by the API to
-- sign part uploads; nobody else can learn the location of an unfinished upload.
create or replace function public.upload_target(p_evidence uuid)
returns table (storage_bucket text, storage_key text, size_bytes bigint, mime_type text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null or v_item.created_by <> (select auth.uid()) or not (select private.can_access_evidence(p_evidence)) then
    raise exception 'you cannot upload to this item' using errcode = 'insufficient_privilege';
  end if;
  if v_item.status <> 'uploading' then
    raise exception 'this upload is already %', v_item.status using errcode = 'check_violation';
  end if;
  return query select v_item.storage_bucket, v_item.storage_path, v_item.size_bytes, v_item.mime_type;
end;
$$;

-- An item's integrity status, for anyone who can see the item. Lets the API decide whether
-- to run its immediate check without reading the item's storage location.
create or replace function public.integrity_status(p_evidence uuid)
returns table (status public.evidence_status, size_bytes bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (select private.can_access_evidence(p_evidence)) then
    raise exception 'you cannot see this evidence' using errcode = 'insufficient_privilege';
  end if;
  return query select e.status, e.size_bytes from public.evidence_items e where e.id = p_evidence;
end;
$$;

-- The only way to learn where a file is stored. Records the access first.
create or replace function public.record_evidence_access(p_evidence uuid, p_action public.custody_action, p_reason text default null)
returns table (storage_bucket text, storage_key text, storage_version_id text, sha256 text, original_filename text, mime_type text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  if p_action not in ('VIEW', 'DOWNLOAD') then
    raise exception 'access must be VIEW or DOWNLOAD' using errcode = 'check_violation';
  end if;
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null or not (select private.can_access_evidence(p_evidence)) then
    raise exception 'you cannot open this evidence' using errcode = 'insufficient_privilege';
  end if;
  if v_item.status <> 'verified' then
    raise exception 'this file has not passed its integrity check (status: %)', v_item.status using errcode = 'check_violation';
  end if;
  if p_action = 'DOWNLOAD' and length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'a download needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;
  insert into public.custody_events (evidence_id, org_id, action, note, file_sha256, hash_signature)
  values (p_evidence, v_item.org_id, p_action, left(nullif(trim(p_reason), ''), 2000), v_item.verified_sha256, 'server-computed');
  return query select v_item.storage_bucket, v_item.storage_path, v_item.storage_version_id, v_item.verified_sha256,
    v_item.original_filename, v_item.mime_type;
end;
$$;

revoke all on function public.begin_evidence_upload(uuid, text, text, text, bigint, text, public.evidence_kind, timestamptz, text) from public, anon;
revoke all on function public.complete_evidence_upload(uuid) from public, anon;
revoke all on function public.cancel_evidence_upload(uuid, text) from public, anon;
revoke all on function public.upload_target(uuid) from public, anon;
revoke all on function public.integrity_status(uuid) from public, anon;
grant execute on function public.integrity_status(uuid) to authenticated;
grant execute on function public.upload_target(uuid) to authenticated;
revoke all on function public.record_evidence_access(uuid, public.custody_action, text) from public, anon;
grant execute on function public.begin_evidence_upload(uuid, text, text, text, bigint, text, public.evidence_kind, timestamptz, text) to authenticated;
grant execute on function public.complete_evidence_upload(uuid) to authenticated;
grant execute on function public.cancel_evidence_upload(uuid, text) to authenticated;
grant execute on function public.record_evidence_access(uuid, public.custody_action, text) to authenticated;

-- Integrity worker interface (schema not exposed through the API) ---------------
-- Deployment: create a login role for the worker and `grant integrity_worker to <it>`.
-- That role can do nothing except claim jobs and record results.

create schema if not exists worker;
revoke all on schema worker from public, anon, authenticated;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'integrity_worker') then
    create role integrity_worker nologin;
  end if;
end $$;
grant usage on schema worker to integrity_worker, service_role;

create or replace function worker.claim_integrity_job(p_lease interval default '30 minutes')
returns table (job_id uuid, evidence_id uuid, storage_bucket text, storage_key text, expected_sha256 text, expected_size bigint, attempts int)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query
  with next_job as (
    select j.id from private.integrity_jobs j
    where j.status = 'queued' or (j.status = 'running' and j.locked_at < now() - p_lease)
    order by j.created_at
    for update skip locked
    limit 1
  ), claimed as (
    update private.integrity_jobs j
    set status = 'running', locked_at = now(), attempts = j.attempts + 1
    from next_job where j.id = next_job.id
    returning j.id, j.evidence_id, j.attempts
  )
  select c.id, c.evidence_id, e.storage_bucket, e.storage_path, e.sha256, e.size_bytes, c.attempts
  from claimed c join public.evidence_items e on e.id = c.evidence_id;
end;
$$;

-- Claims the job for one item, if it is waiting. Used by the API's immediate check right after
-- an upload completes; the long-running worker picks up anything this does not finish.
create or replace function worker.claim_integrity_job_for(p_evidence uuid, p_lease interval default '30 minutes')
returns table (job_id uuid, evidence_id uuid, storage_bucket text, storage_key text, expected_sha256 text, expected_size bigint, attempts int)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query
  with next_job as (
    select j.id from private.integrity_jobs j
    where j.evidence_id = p_evidence
      and (j.status = 'queued' or (j.status = 'running' and j.locked_at < now() - p_lease))
    order by j.created_at
    for update skip locked
    limit 1
  ), claimed as (
    update private.integrity_jobs j
    set status = 'running', locked_at = now(), attempts = j.attempts + 1
    from next_job where j.id = next_job.id
    returning j.id, j.evidence_id, j.attempts
  )
  select c.id, c.evidence_id, e.storage_bucket, e.storage_path, e.sha256, e.size_bytes, c.attempts
  from claimed c join public.evidence_items e on e.id = c.evidence_id;
end;
$$;

-- Gives an unfinished claim back to the queue (for example when the API's time budget is too
-- small for the file), without counting it as a failed attempt.
create or replace function worker.release_integrity_job(p_job uuid)
returns void
language sql volatile security definer set search_path = ''
as $$
  update private.integrity_jobs set status = 'queued', locked_at = null, attempts = greatest(attempts - 1, 0)
  where id = p_job and status = 'running';
$$;

-- Records the worker's result. p_error set = the object could not be read; the job is retried
-- up to p_max_attempts times, then the item is marked failed. Otherwise the computed hash and
-- size decide between verified and mismatch.
create or replace function worker.record_integrity_result(
  p_job uuid, p_sha256 text, p_size bigint, p_version_id text, p_error text default null, p_max_attempts int default 5)
returns public.evidence_status
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.integrity_jobs;
  v_item public.evidence_items;
  v_status public.evidence_status;
begin
  select * into v_job from private.integrity_jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.status <> 'running' then
    raise exception 'job % is not running', p_job;
  end if;
  select * into v_item from public.evidence_items e where e.id = v_job.evidence_id for update;
  perform set_config('openpinna.system_actor', 'integrity-worker', true);

  if p_error is not null then
    if v_job.attempts < p_max_attempts then
      update private.integrity_jobs set status = 'queued', locked_at = null, last_error = left(p_error, 2000) where id = p_job;
      return v_item.status;
    end if;
    update private.integrity_jobs set status = 'failed', last_error = left(p_error, 2000), finished_at = now() where id = p_job;
    update public.evidence_items set status = 'failed' where id = v_item.id;
    insert into public.custody_events (evidence_id, org_id, action, note, file_sha256, hash_signature)
    values (v_item.id, v_item.org_id, 'VERIFICATION_FAILED',
      'The stored file could not be read after ' || v_job.attempts || ' attempts: ' || left(p_error, 1500), v_item.sha256, 'server-computed');
    perform set_config('openpinna.system_actor', '', true);
    return 'failed';
  end if;

  if p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'sha256 must be 64 lowercase hex characters';
  end if;

  if p_sha256 = v_item.sha256 and (v_item.size_bytes is null or p_size = v_item.size_bytes) then
    v_status := 'verified';
    update public.evidence_items
      set status = 'verified', verified_sha256 = p_sha256, verified_at = now(), storage_version_id = p_version_id
      where id = v_item.id;
    insert into public.custody_events (evidence_id, org_id, action, note, file_sha256, hash_signature)
    values (v_item.id, v_item.org_id, 'HASH_VERIFIED',
      'Stored file re-hashed by the integrity worker: ' || p_size || ' bytes, SHA-256 matches the uploader''s device.',
      p_sha256, 'server-computed');
  else
    v_status := 'mismatch';
    update public.evidence_items
      set status = 'mismatch', verified_sha256 = p_sha256, verified_at = now(), storage_version_id = p_version_id
      where id = v_item.id;
    insert into public.custody_events (evidence_id, org_id, action, note, file_sha256, hash_signature)
    values (v_item.id, v_item.org_id, 'HASH_MISMATCH',
      'Stored file does not match what the uploader''s device sent. Device: ' || v_item.sha256 || ', '
        || coalesce(v_item.size_bytes::text, '?') || ' bytes. Stored: ' || p_sha256 || ', ' || p_size || ' bytes.',
      p_sha256, 'server-computed');
  end if;

  update private.integrity_jobs set status = 'done', finished_at = now(), last_error = null where id = p_job;
  perform set_config('openpinna.system_actor', '', true);
  return v_status;
end;
$$;

revoke all on function worker.claim_integrity_job(interval) from public, anon, authenticated;
revoke all on function worker.record_integrity_result(uuid, text, bigint, text, text, int) from public, anon, authenticated;
grant execute on function worker.claim_integrity_job(interval) to integrity_worker, service_role;
revoke all on function worker.claim_integrity_job_for(uuid, interval) from public, anon, authenticated;
revoke all on function worker.release_integrity_job(uuid) from public, anon, authenticated;
grant execute on function worker.claim_integrity_job_for(uuid, interval) to integrity_worker, service_role;
grant execute on function worker.release_integrity_job(uuid) to integrity_worker, service_role;
grant execute on function worker.record_integrity_result(uuid, text, bigint, text, text, int) to integrity_worker, service_role;
