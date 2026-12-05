-- Disclosure and retention, part 2 of 2.
--
-- What this adds
--   * Retention schedules. An organization keeps a list of retention policies (for example
--     "Summary conviction offences, 2 years after the case closes"), each tied to an offence
--     category and its legal basis. A case is assigned a policy; the clock starts when the case
--     closes. A policy's length cannot be changed once created, so a retention date can never
--     move silently: make a new policy instead.
--   * Legal holds. A hold on a case or on one item stops disposal in the database, and the
--     storage service also switches on the storage's own legal hold (S3 Object Lock) for every
--     affected file, so even storage credentials cannot delete it. Releasing needs an admin and
--     a reason.
--   * Disposition with two approvers. An admin asks to dispose of an item whose retention has
--     run out. Two other people (admins or auditors, neither the requester) must approve. Only
--     then can the storage service delete the stored file. The item's record and its full
--     chain of custody are kept forever, ending in a DISPOSED event, so the disposal itself is
--     provable.
--   * Disclosure packages. An investigator or admin bundles verified items from a case for a
--     named recipient (for example Crown counsel or defence counsel), with a purpose and an
--     expiry of at most 90 days. The recipient gets a secret link; only its SHA-256 is stored.
--     Every open, view, download and manifest request is logged with time, IP and browser, and
--     written to each item's chain of custody. A package can be revoked at any time.
--     Recipients receive the exact original files, so the SHA-256 in the manifest can be checked
--     against what they hold; the watermark is shown on the disclosure page, not burned into
--     the evidence (altering the file would break that check).
--   * Verification manifests. A JSON document listing each item's verified SHA-256 and its
--     complete chain of custody, which the API signs (Ed25519) and anyone can check offline with
--     tools/verify-manifest.ts or the /verify page.
--
-- Recipients have no account. Their requests reach the database only through the API, which
-- holds the evidence_service role; the anon and authenticated roles cannot call those functions.

-- Helpers ---------------------------------------------------------------------

-- A signed-in member with completed two-step sign-in and one of these roles in the organization.
create or replace function private.is_staff(p_org uuid, p_roles public.member_role[])
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select private.mfa_verified()) and (select private.has_role(p_org, p_roles));
$$;
revoke all on function private.is_staff(uuid, public.member_role[]) from public;
grant execute on function private.is_staff(uuid, public.member_role[]) to authenticated;

-- The service role used by the API for work that must not be done with a member's token:
-- disclosure links (recipients have no account), storage legal holds and disposal (the database
-- records a storage change only after the storage confirmed it).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'evidence_service') then
    create role evidence_service nologin;
  end if;
end $$;
grant usage on schema worker to evidence_service;

-- Retention schedules ------------------------------------------------------------

create table public.retention_policies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  name text not null check (length(name) between 1 and 200),
  offence_category text not null check (length(offence_category) between 1 and 200),
  retention_days int check (retention_days between 1 and 36500), -- null: keep indefinitely
  basis text check (length(basis) <= 2000),
  active boolean not null default true,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name)
);
create index retention_policies_created_by_idx on public.retention_policies(created_by);
create trigger retention_policies_touch before update on public.retention_policies
for each row execute function private.touch_updated_at();

alter table public.retention_policies enable row level security;
revoke all on public.retention_policies from anon, authenticated;
grant select, insert on public.retention_policies to authenticated;
-- The length is fixed once a policy exists; only its wording and whether it is offered can change.
grant update (name, basis, active) on public.retention_policies to authenticated;

create policy "members read retention policies" on public.retention_policies
for select to authenticated
using ( (select private.mfa_verified()) and (select private.is_member(org_id)) );

create policy "admins add retention policies" on public.retention_policies
for insert to authenticated
with check ( (select private.is_staff(org_id, array['admin']::public.member_role[])) and created_by = (select auth.uid()) );

create policy "admins edit retention policies" on public.retention_policies
for update to authenticated
using ( (select private.is_staff(org_id, array['admin']::public.member_role[])) )
with check ( (select private.is_staff(org_id, array['admin']::public.member_role[])) );

alter table public.cases
  add column retention_policy_id uuid references public.retention_policies(id) on delete restrict,
  add column closed_at timestamptz;
create index cases_retention_policy_idx on public.cases(retention_policy_id);
update public.cases set closed_at = updated_at where status <> 'open' and closed_at is null;

-- The retention clock starts when a case closes and stops if it is reopened.
create or replace function private.track_case_closure()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'open' then
    new.closed_at := null;
  elsif tg_op = 'INSERT' or old.status = 'open' then
    new.closed_at := now();
  else
    new.closed_at := old.closed_at;
  end if;
  return new;
end;
$$;
create trigger cases_closure before insert or update on public.cases
for each row execute function private.track_case_closure();

-- The date until which an item must be kept, or null while it has no end yet (no policy, an
-- indefinite policy, or an open case).
create or replace function private.retain_until(p_evidence uuid)
returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select c.closed_at + make_interval(days => p.retention_days)
  from public.evidence_items e
  join public.cases c on c.id = e.case_id
  join public.retention_policies p on p.id = c.retention_policy_id
  where e.id = p_evidence and c.closed_at is not null and p.retention_days is not null;
$$;
revoke all on function private.retain_until(uuid) from public;

-- Legal holds -------------------------------------------------------------------------

create table public.legal_holds (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  case_id uuid references public.cases(id) on delete restrict,
  evidence_id uuid references public.evidence_items(id) on delete restrict,
  reason text not null check (length(reason) between 5 and 2000),
  authority text check (length(authority) <= 500), -- for example a court file or preservation order
  placed_by uuid not null references auth.users(id),
  placed_at timestamptz not null default now(),
  released_by uuid references auth.users(id),
  released_at timestamptz,
  release_reason text check (length(release_reason) between 5 and 2000),
  check ((case_id is null) <> (evidence_id is null)),
  check ((released_at is null) = (released_by is null) and (released_at is null) = (release_reason is null))
);
create index legal_holds_case_idx on public.legal_holds(case_id) where released_at is null;
create index legal_holds_evidence_idx on public.legal_holds(evidence_id) where released_at is null;
create index legal_holds_org_idx on public.legal_holds(org_id);
create index legal_holds_placed_by_idx on public.legal_holds(placed_by);
create index legal_holds_released_by_idx on public.legal_holds(released_by);

create or replace function private.on_hold(p_evidence uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.legal_holds h, public.evidence_items e
    where e.id = p_evidence and h.released_at is null
      and (h.evidence_id = e.id or h.case_id = e.case_id)
  );
$$;
revoke all on function private.on_hold(uuid) from public;
grant execute on function private.on_hold(uuid) to authenticated;

alter table public.legal_holds enable row level security;
revoke all on public.legal_holds from anon, authenticated;
grant select on public.legal_holds to authenticated;
create policy "people with access see holds" on public.legal_holds
for select to authenticated
using (
  case when case_id is not null then (select private.can_access_case(case_id))
       else (select private.can_access_evidence(evidence_id)) end
);

-- Storage hold state, recorded by the storage service after the storage confirms it.
alter table public.evidence_items
  add column storage_hold_applied boolean not null default false,
  add column storage_hold_error text,
  add column storage_hold_checked_at timestamptz;
grant select (storage_hold_applied, storage_hold_error, storage_hold_checked_at) on public.evidence_items to authenticated;

-- Writes one custody event as a named OpenPinna service (see private.chain_custody_event).
create or replace function private.system_custody(p_service text, p_evidence uuid, p_action public.custody_action, p_note text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_previous text := current_setting('openpinna.system_actor', true);
begin
  perform set_config('openpinna.system_actor', p_service, true);
  insert into public.custody_events (evidence_id, org_id, action, note, hash_signature)
  select e.id, e.org_id, p_action, left(p_note, 2000), 'server-computed' from public.evidence_items e where e.id = p_evidence;
  perform set_config('openpinna.system_actor', coalesce(v_previous, ''), true);
end;
$$;
revoke all on function private.system_custody(text, uuid, public.custody_action, text) from public;

-- Writes one custody event as the signed-in member.
create or replace function private.member_custody(p_evidence uuid, p_action public.custody_action, p_note text)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.custody_events (evidence_id, org_id, action, note, hash_signature)
  select e.id, e.org_id, p_action, left(p_note, 2000), 'server-computed' from public.evidence_items e where e.id = p_evidence;
$$;
revoke all on function private.member_custody(uuid, public.custody_action, text) from public;

create or replace function public.place_legal_hold(p_case uuid, p_evidence uuid, p_reason text, p_authority text default null)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid;
  v_case uuid := p_case;
  v_id uuid;
  v_item uuid;
begin
  if (p_case is null) = (p_evidence is null) then
    raise exception 'a hold covers either a whole case or one item' using errcode = 'check_violation';
  end if;
  if p_evidence is not null then
    select e.case_id into v_case from public.evidence_items e where e.id = p_evidence;
  end if;
  select c.org_id into v_org from public.cases c where c.id = v_case;
  if v_org is null or not (select private.can_access_case(v_case))
     or not (select private.has_role(v_org, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot place a hold here' using errcode = 'insufficient_privilege';
  end if;
  if length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'a hold needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;

  insert into public.legal_holds (org_id, case_id, evidence_id, reason, authority, placed_by)
  values (v_org, p_case, p_evidence, trim(p_reason), nullif(trim(p_authority), ''), (select auth.uid()))
  returning id into v_id;

  for v_item in
    select e.id from public.evidence_items e
    where (p_evidence is not null and e.id = p_evidence) or (p_case is not null and e.case_id = p_case)
  loop
    perform private.member_custody(v_item, 'HOLD_PLACED',
      'Legal hold ' || v_id || ': ' || trim(p_reason) || coalesce(' (authority: ' || nullif(trim(p_authority), '') || ')', ''));
  end loop;
  perform pg_notify('storage_holds', v_id::text);
  return v_id;
end;
$$;

create or replace function public.release_legal_hold(p_hold uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_hold public.legal_holds;
  v_item uuid;
begin
  select * into v_hold from public.legal_holds h where h.id = p_hold for update;
  if v_hold.id is null or not (select private.is_staff(v_hold.org_id, array['admin']::public.member_role[]))
     or not (case when v_hold.case_id is not null then (select private.can_access_case(v_hold.case_id))
                  else (select private.can_access_evidence(v_hold.evidence_id)) end) then
    raise exception 'only an admin can release a legal hold' using errcode = 'insufficient_privilege';
  end if;
  if v_hold.released_at is not null then
    raise exception 'this hold was already released' using errcode = 'check_violation';
  end if;
  if length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'releasing a hold needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;
  update public.legal_holds set released_at = now(), released_by = (select auth.uid()), release_reason = trim(p_reason) where id = p_hold;
  for v_item in
    select e.id from public.evidence_items e
    where e.id = v_hold.evidence_id or (v_hold.case_id is not null and e.case_id = v_hold.case_id)
  loop
    perform private.member_custody(v_item, 'HOLD_RELEASED', 'Legal hold ' || p_hold || ' released: ' || trim(p_reason));
  end loop;
  perform pg_notify('storage_holds', p_hold::text);
end;
$$;

-- Assigning a retention policy to a case ---------------------------------------------------

create or replace function public.set_case_retention(p_case uuid, p_policy uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_case public.cases;
begin
  select * into v_case from public.cases c where c.id = p_case for update;
  if v_case.id is null or not (select private.can_manage_case(p_case)) then
    raise exception 'you cannot change this case''s retention' using errcode = 'insufficient_privilege';
  end if;
  if p_policy is not null and not exists (
    select 1 from public.retention_policies p where p.id = p_policy and p.org_id = v_case.org_id and p.active) then
    raise exception 'choose an active retention policy from your organization' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.disposition_requests d join public.evidence_items e on e.id = d.evidence_id
             where e.case_id = p_case and d.status in ('pending', 'approved', 'disposing')) then
    raise exception 'an item in this case has a disposal in progress; cancel it before changing retention' using errcode = 'check_violation';
  end if;
  -- Members have no update grant on retention_policy_id; this function is the only way to set it.
  update public.cases set retention_policy_id = p_policy where id = p_case;
end;
$$;

-- Disposition: retention ended, two approvers, then the storage service deletes ---------------

create table public.disposition_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  reason text not null check (length(reason) between 5 and 2000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled', 'disposing', 'disposed')),
  requested_by uuid not null references auth.users(id),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  disposing_by uuid references auth.users(id),
  disposing_at timestamptz,
  disposed_at timestamptz,
  last_error text
);
create unique index disposition_one_open_per_item on public.disposition_requests(evidence_id)
  where status in ('pending', 'approved', 'disposing');
create index disposition_requests_org_idx on public.disposition_requests(org_id, requested_at desc);
create index disposition_requests_requested_by_idx on public.disposition_requests(requested_by);
create index disposition_requests_disposing_by_idx on public.disposition_requests(disposing_by);

create table public.disposition_approvals (
  request_id uuid not null references public.disposition_requests(id) on delete restrict,
  approver uuid not null references auth.users(id),
  org_id uuid not null references public.organizations(id) on delete restrict,
  approve boolean not null,
  note text check (length(note) <= 2000),
  created_at timestamptz not null default now(),
  primary key (request_id, approver)
);
create index disposition_approvals_approver_idx on public.disposition_approvals(approver);
create index disposition_approvals_org_idx on public.disposition_approvals(org_id);

alter table public.disposition_requests enable row level security;
alter table public.disposition_approvals enable row level security;
revoke all on public.disposition_requests, public.disposition_approvals from anon, authenticated;
grant select on public.disposition_requests, public.disposition_approvals to authenticated;
create policy "people with access see disposal requests" on public.disposition_requests
for select to authenticated using ( (select private.can_access_evidence(evidence_id)) );
create policy "people with access see disposal decisions" on public.disposition_approvals
for select to authenticated using (
  exists (select 1 from public.disposition_requests d where d.id = request_id and (select private.can_access_evidence(d.evidence_id)))
);

-- Why an item cannot be disposed of yet, or null when it can.
create or replace function private.disposal_blocker(p_evidence uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
  v_until timestamptz;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null then return 'the item does not exist'; end if;
  if v_item.status not in ('verified', 'mismatch', 'failed') then return 'the item has no stored file to dispose of (status: ' || v_item.status || ')'; end if;
  if (select private.on_hold(p_evidence)) then return 'the item is under a legal hold'; end if;
  v_until := (select private.retain_until(p_evidence));
  if v_until is null then return 'the item has no retention end date yet (its case needs a retention policy with a fixed length, and must be closed)'; end if;
  if v_until > now() then return 'the item must be kept until ' || to_char(v_until at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"'); end if;
  return null;
end;
$$;
revoke all on function private.disposal_blocker(uuid) from public;

-- Eligibility for the workspace: retention date, hold and any blocker, for items the member can see.
create or replace function public.retention_status(p_case uuid)
returns table (evidence_id uuid, retain_until timestamptz, on_hold boolean, disposal_blocker text)
language sql stable security definer set search_path = ''
as $$
  select e.id, private.retain_until(e.id), private.on_hold(e.id), private.disposal_blocker(e.id)
  from public.evidence_items e
  where e.case_id = p_case and (select private.can_access_case(p_case));
$$;

create or replace function public.request_disposition(p_evidence uuid, p_reason text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
  v_blocker text;
  v_id uuid;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence for update;
  if v_item.id is null or not (select private.can_access_evidence(p_evidence))
     or not (select private.is_staff(v_item.org_id, array['admin']::public.member_role[])) then
    raise exception 'only an admin can ask to dispose of evidence' using errcode = 'insufficient_privilege';
  end if;
  if length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'a disposal request needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;
  v_blocker := (select private.disposal_blocker(p_evidence));
  if v_blocker is not null then
    raise exception 'this item cannot be disposed of: %', v_blocker using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.disposition_requests d where d.evidence_id = p_evidence and d.status in ('pending', 'approved', 'disposing')) then
    raise exception 'a disposal request for this item is already open' using errcode = 'check_violation';
  end if;
  insert into public.disposition_requests (org_id, evidence_id, reason, requested_by)
  values (v_item.org_id, p_evidence, trim(p_reason), (select auth.uid())) returning id into v_id;
  perform private.member_custody(p_evidence, 'DISPOSITION_REQUESTED', 'Disposal request ' || v_id || ': ' || trim(p_reason));
  return v_id;
end;
$$;

-- Two approvals from admins or auditors other than the requester approve; any rejection rejects.
create or replace function public.decide_disposition(p_request uuid, p_approve boolean, p_note text default null)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
  v_uid uuid := (select auth.uid());
  v_approvals int;
begin
  select * into v_req from public.disposition_requests d where d.id = p_request for update;
  if v_req.id is null or not (select private.can_access_evidence(v_req.evidence_id))
     or not (select private.is_staff(v_req.org_id, array['admin', 'auditor']::public.member_role[])) then
    raise exception 'only admins and auditors can decide on a disposal' using errcode = 'insufficient_privilege';
  end if;
  if v_req.requested_by = v_uid then
    raise exception 'the person who asked for a disposal cannot approve it' using errcode = 'insufficient_privilege';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'this request is already %', v_req.status using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.disposition_approvals a where a.request_id = p_request and a.approver = v_uid) then
    raise exception 'you have already decided on this request' using errcode = 'check_violation';
  end if;
  if not p_approve and length(coalesce(trim(p_note), '')) < 5 then
    raise exception 'a rejection needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;

  insert into public.disposition_approvals (request_id, approver, org_id, approve, note)
  values (p_request, v_uid, v_req.org_id, p_approve, nullif(trim(p_note), ''));

  if not p_approve then
    update public.disposition_requests set status = 'rejected', decided_at = now() where id = p_request;
    perform private.member_custody(v_req.evidence_id, 'DISPOSITION_REJECTED', 'Disposal request ' || p_request || ' rejected: ' || trim(p_note));
    return 'rejected';
  end if;

  perform private.member_custody(v_req.evidence_id, 'DISPOSITION_APPROVED',
    'Disposal request ' || p_request || ' approved' || coalesce(': ' || nullif(trim(p_note), ''), ''));
  select count(*) into v_approvals from public.disposition_approvals a where a.request_id = p_request and a.approve;
  if v_approvals >= 2 then
    if (select private.disposal_blocker(v_req.evidence_id)) is not null then
      raise exception 'this item can no longer be disposed of: %', (select private.disposal_blocker(v_req.evidence_id)) using errcode = 'check_violation';
    end if;
    update public.disposition_requests set status = 'approved', decided_at = now() where id = p_request;
    return 'approved';
  end if;
  return 'pending';
end;
$$;

create or replace function public.cancel_disposition(p_request uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
begin
  select * into v_req from public.disposition_requests d where d.id = p_request for update;
  if v_req.id is null or not (select private.can_access_evidence(v_req.evidence_id))
     or not (select private.is_staff(v_req.org_id, array['admin']::public.member_role[])) then
    raise exception 'only an admin can cancel a disposal request' using errcode = 'insufficient_privilege';
  end if;
  if v_req.status not in ('pending', 'approved') then
    raise exception 'this request is already %', v_req.status using errcode = 'check_violation';
  end if;
  if length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'cancelling needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;
  update public.disposition_requests set status = 'cancelled', decided_at = now() where id = p_request;
  perform private.member_custody(v_req.evidence_id, 'NOTE', 'Disposal request ' || p_request || ' cancelled: ' || trim(p_reason));
end;
$$;

-- An admin starts an approved disposal. The storage service then deletes the file and records
-- the result; a start that never finished can be restarted after 15 minutes.
create or replace function public.authorize_disposal(p_request uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
  v_blocker text;
begin
  select * into v_req from public.disposition_requests d where d.id = p_request for update;
  if v_req.id is null or not (select private.can_access_evidence(v_req.evidence_id))
     or not (select private.is_staff(v_req.org_id, array['admin']::public.member_role[])) then
    raise exception 'only an admin can carry out a disposal' using errcode = 'insufficient_privilege';
  end if;
  if not (v_req.status = 'approved' or (v_req.status = 'disposing' and v_req.disposing_at < now() - interval '15 minutes')) then
    raise exception '%', case v_req.status
      when 'pending' then 'this disposal still needs two approvals before it can be carried out'
      when 'disposing' then 'this disposal is already being carried out; try again in 15 minutes if it did not finish'
      else format('this disposal request is %s and cannot be carried out', v_req.status) end
      using errcode = 'check_violation';
  end if;
  v_blocker := (select private.disposal_blocker(v_req.evidence_id));
  if v_blocker is not null then
    raise exception 'this item can no longer be disposed of: %', v_blocker using errcode = 'check_violation';
  end if;
  update public.disposition_requests
    set status = 'disposing', disposing_by = (select auth.uid()), disposing_at = now(), last_error = null
    where id = p_request;
end;
$$;

-- Disclosure packages ------------------------------------------------------------------------

create table public.disclosure_packages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  case_id uuid not null references public.cases(id) on delete restrict,
  title text not null check (length(title) between 1 and 300),
  recipient_name text not null check (length(recipient_name) between 1 and 200),
  recipient_org text check (length(recipient_org) <= 200),
  recipient_email text check (length(recipient_email) <= 320),
  purpose text not null check (length(purpose) between 5 and 2000),
  expires_at timestamptz not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  revoke_reason text check (length(revoke_reason) <= 2000),
  check ((revoked_at is null) = (revoked_by is null))
);
create index disclosure_packages_case_idx on public.disclosure_packages(case_id, created_at desc);
create index disclosure_packages_org_idx on public.disclosure_packages(org_id);
create index disclosure_packages_created_by_idx on public.disclosure_packages(created_by);
create index disclosure_packages_revoked_by_idx on public.disclosure_packages(revoked_by);

create table public.disclosure_items (
  package_id uuid not null references public.disclosure_packages(id) on delete restrict,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  primary key (package_id, evidence_id)
);
create index disclosure_items_evidence_idx on public.disclosure_items(evidence_id);
create index disclosure_items_org_idx on public.disclosure_items(org_id);

create table public.disclosure_access_log (
  id bigint generated always as identity primary key,
  package_id uuid not null references public.disclosure_packages(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  evidence_id uuid references public.evidence_items(id) on delete restrict,
  action text not null check (action in ('opened', 'viewed', 'downloaded', 'manifest')),
  ip inet,
  user_agent text check (length(user_agent) <= 500),
  created_at timestamptz not null default now()
);
create index disclosure_access_log_package_idx on public.disclosure_access_log(package_id, created_at desc);
create index disclosure_access_log_org_idx on public.disclosure_access_log(org_id);
create index disclosure_access_log_evidence_idx on public.disclosure_access_log(evidence_id);

alter table public.disclosure_packages enable row level security;
alter table public.disclosure_items enable row level security;
alter table public.disclosure_access_log enable row level security;
revoke all on public.disclosure_packages, public.disclosure_items, public.disclosure_access_log from anon, authenticated;
grant select (id, org_id, case_id, title, recipient_name, recipient_org, recipient_email, purpose, expires_at,
  created_by, created_at, revoked_at, revoked_by, revoke_reason) on public.disclosure_packages to authenticated;
grant select on public.disclosure_items, public.disclosure_access_log to authenticated;
create policy "people with case access see disclosures" on public.disclosure_packages
for select to authenticated using ( (select private.can_access_case(case_id)) );
create policy "people with case access see disclosed items" on public.disclosure_items
for select to authenticated using (
  exists (select 1 from public.disclosure_packages p where p.id = package_id and (select private.can_access_case(p.case_id)))
);
create policy "people with case access see disclosure access" on public.disclosure_access_log
for select to authenticated using (
  exists (select 1 from public.disclosure_packages p where p.id = package_id and (select private.can_access_case(p.case_id)))
);

-- Returns the package id and the secret token. The token is shown once; only its hash is kept.
create or replace function public.create_disclosure_package(
  p_case uuid, p_title text, p_recipient_name text, p_recipient_org text, p_recipient_email text,
  p_purpose text, p_expires_at timestamptz, p_evidence uuid[])
returns table (package_id uuid, token text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_case public.cases;
  v_token text := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  v_id uuid;
  v_item uuid;
  v_count int;
begin
  select * into v_case from public.cases c where c.id = p_case;
  if v_case.id is null or not (select private.can_manage_case(p_case)) then
    raise exception 'you cannot disclose evidence from this case' using errcode = 'insufficient_privilege';
  end if;
  if p_evidence is null or cardinality(p_evidence) = 0 or cardinality(p_evidence) > 500 then
    raise exception 'choose between 1 and 500 items to disclose' using errcode = 'check_violation';
  end if;
  select count(*) into v_count from public.evidence_items e
  where e.id = any (p_evidence) and e.case_id = p_case and e.status = 'verified';
  if v_count <> (select count(distinct x) from unnest(p_evidence) x) then
    raise exception 'every disclosed item must belong to this case and have passed its integrity check' using errcode = 'check_violation';
  end if;
  if p_expires_at is null or p_expires_at < now() + interval '1 hour' or p_expires_at > now() + interval '90 days' then
    raise exception 'a disclosure link must expire between 1 hour and 90 days from now' using errcode = 'check_violation';
  end if;
  if length(coalesce(trim(p_purpose), '')) < 5 then
    raise exception 'state the purpose of the disclosure (at least 5 characters)' using errcode = 'check_violation';
  end if;
  if p_recipient_email is not null and trim(p_recipient_email) <> '' and trim(p_recipient_email) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'the recipient email address is not valid' using errcode = 'check_violation';
  end if;

  insert into public.disclosure_packages (org_id, case_id, title, recipient_name, recipient_org, recipient_email, purpose, expires_at, token_hash, created_by)
  values (v_case.org_id, p_case, trim(p_title), trim(p_recipient_name), nullif(trim(p_recipient_org), ''), nullif(trim(p_recipient_email), ''),
    trim(p_purpose), p_expires_at, encode(extensions.digest(v_token, 'sha256'), 'hex'), (select auth.uid()))
  returning id into v_id;

  for v_item in select distinct x from unnest(p_evidence) x loop
    insert into public.disclosure_items (package_id, evidence_id, org_id) values (v_id, v_item, v_case.org_id);
    -- The custody note names the package, not the recipient, so a manifest given to one
    -- recipient does not reveal who else received the item. The package record holds the rest.
    perform private.member_custody(v_item, 'DISCLOSED',
      'Disclosed in package ' || v_id || ', link expires ' || to_char(p_expires_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"'));
  end loop;
  return query select v_id, v_token;
end;
$$;

create or replace function public.revoke_disclosure_package(p_package uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_pkg public.disclosure_packages;
  v_item uuid;
begin
  select * into v_pkg from public.disclosure_packages p where p.id = p_package for update;
  if v_pkg.id is null or not (select private.can_manage_case(v_pkg.case_id)) then
    raise exception 'you cannot revoke this disclosure' using errcode = 'insufficient_privilege';
  end if;
  if v_pkg.revoked_at is not null then
    raise exception 'this disclosure was already revoked' using errcode = 'check_violation';
  end if;
  if length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'revoking needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;
  update public.disclosure_packages set revoked_at = now(), revoked_by = (select auth.uid()), revoke_reason = trim(p_reason) where id = p_package;
  for v_item in select i.evidence_id from public.disclosure_items i where i.package_id = p_package loop
    perform private.member_custody(v_item, 'DISCLOSURE_REVOKED', 'Disclosure package ' || p_package || ' revoked: ' || trim(p_reason));
  end loop;
end;
$$;

-- Verification manifests ----------------------------------------------------------------------

-- The manifest body for a set of items: metadata, verified hash and the complete custody chain
-- with every field the hash covers. Timestamps are in the exact form the hashes use.
create or replace function private.manifest_items(p_items uuid[])
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'evidence_id', e.id,
    'title', e.title,
    'case_number', c.case_number,
    'original_filename', e.original_filename,
    'mime_type', e.mime_type,
    'kind', e.kind,
    'size_bytes', e.size_bytes,
    'captured_at', to_char(e.captured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'source_device', e.source_device,
    'status', e.status,
    'device_sha256', e.sha256,
    'verified_sha256', e.verified_sha256,
    'verified_at', to_char(e.verified_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'custody', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'chain_index', ce.chain_index,
        'hash_version', ce.hash_version,
        'action', ce.action,
        'actor_id', ce.actor_id,
        'actor_label', ce.actor_label,
        'actor_name', pr.full_name,
        'note', ce.note,
        'file_sha256', ce.file_sha256,
        'prev_hash', ce.prev_hash,
        'hash_signature', ce.hash_signature,
        'created_at', to_char(ce.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) order by ce.chain_index), '[]'::jsonb)
      from public.custody_events ce left join public.profiles pr on pr.id = ce.actor_id
      where ce.evidence_id = e.id)
  ) order by e.created_at, e.id), '[]'::jsonb)
  from public.evidence_items e left join public.cases c on c.id = e.case_id
  where e.id = any (p_items);
$$;
revoke all on function private.manifest_items(uuid[]) from public;

-- For members: a manifest of a case's verified items (or a chosen subset). Recorded as an
-- EXPORT in each item's chain of custody before the manifest is built, so the manifest shows
-- its own export.
create or replace function public.evidence_manifest(p_case uuid, p_evidence uuid[] default null)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_case public.cases;
  v_items uuid[];
  v_item uuid;
begin
  select * into v_case from public.cases c where c.id = p_case;
  if v_case.id is null or not (select private.can_access_case(p_case))
     or not (select private.has_role(v_case.org_id, array['investigator', 'auditor', 'admin']::public.member_role[])) then
    raise exception 'you cannot export a manifest for this case' using errcode = 'insufficient_privilege';
  end if;
  select array_agg(e.id order by e.created_at) into v_items from public.evidence_items e
  where e.case_id = p_case and e.status in ('verified', 'mismatch', 'disposed')
    and (p_evidence is null or e.id = any (p_evidence));
  if v_items is null then
    raise exception 'this case has no checked items to include' using errcode = 'check_violation';
  end if;
  foreach v_item in array v_items loop
    perform private.member_custody(v_item, 'EXPORT', 'Verification manifest exported');
  end loop;
  return jsonb_build_object(
    'format', 'openpinna-manifest/1',
    'generated_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'organization', (select o.name from public.organizations o where o.id = v_case.org_id),
    'case', jsonb_build_object('id', v_case.id, 'case_number', v_case.case_number, 'title', v_case.title),
    'disclosure', null,
    'items', private.manifest_items(v_items));
end;
$$;

-- Service functions for recipients (evidence_service only) --------------------------------------

-- The single error a recipient sees for any bad link, so a guess learns nothing.
create or replace function private.package_for_token(p_token text)
returns public.disclosure_packages
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_pkg public.disclosure_packages;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'this disclosure link is invalid, expired or revoked' using errcode = 'insufficient_privilege';
  end if;
  select * into v_pkg from public.disclosure_packages p
  where p.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_pkg.id is null or v_pkg.revoked_at is not null or v_pkg.expires_at <= now() then
    raise exception 'this disclosure link is invalid, expired or revoked' using errcode = 'insufficient_privilege';
  end if;
  return v_pkg;
end;
$$;
revoke all on function private.package_for_token(text) from public;

create or replace function private.package_summary(p_pkg public.disclosure_packages)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_pkg.id,
    'title', p_pkg.title,
    'recipient_name', p_pkg.recipient_name,
    'recipient_org', p_pkg.recipient_org,
    'purpose', p_pkg.purpose,
    'organization', (select o.name from public.organizations o where o.id = p_pkg.org_id),
    'case_number', (select c.case_number from public.cases c where c.id = p_pkg.case_id),
    'created_at', to_char(p_pkg.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'expires_at', to_char(p_pkg.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
$$;
revoke all on function private.package_summary(public.disclosure_packages) from public;

create or replace function worker.disclosure_open(p_token text, p_ip inet, p_user_agent text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_pkg public.disclosure_packages := private.package_for_token(p_token);
begin
  insert into public.disclosure_access_log (package_id, org_id, action, ip, user_agent)
  values (v_pkg.id, v_pkg.org_id, 'opened', p_ip, left(p_user_agent, 500));
  return private.package_summary(v_pkg) || jsonb_build_object('items', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'evidence_id', e.id, 'title', e.title, 'original_filename', e.original_filename, 'mime_type', e.mime_type,
      'kind', e.kind, 'size_bytes', e.size_bytes, 'sha256', e.verified_sha256, 'status', e.status
    ) order by e.created_at, e.id), '[]'::jsonb)
    from public.disclosure_items i join public.evidence_items e on e.id = i.evidence_id
    where i.package_id = v_pkg.id));
end;
$$;

create or replace function worker.disclosure_file(p_token text, p_evidence uuid, p_action text, p_ip inet, p_user_agent text)
returns table (storage_bucket text, storage_key text, storage_version_id text, sha256 text, original_filename text, mime_type text, recipient_name text, package_id uuid)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_pkg public.disclosure_packages := private.package_for_token(p_token);
  v_item public.evidence_items;
begin
  if p_action not in ('VIEW', 'DOWNLOAD') then
    raise exception 'access must be VIEW or DOWNLOAD' using errcode = 'check_violation';
  end if;
  select e.* into v_item from public.disclosure_items i join public.evidence_items e on e.id = i.evidence_id
  where i.package_id = v_pkg.id and i.evidence_id = p_evidence;
  if v_item.id is null then
    raise exception 'that item is not part of this disclosure' using errcode = 'insufficient_privilege';
  end if;
  if v_item.status <> 'verified' then
    raise exception 'this item is no longer available (status: %)', v_item.status using errcode = 'check_violation';
  end if;
  insert into public.disclosure_access_log (package_id, org_id, evidence_id, action, ip, user_agent)
  values (v_pkg.id, v_pkg.org_id, p_evidence, case p_action when 'VIEW' then 'viewed' else 'downloaded' end, p_ip, left(p_user_agent, 500));
  perform private.system_custody('disclosure-portal', p_evidence, 'DISCLOSURE_OPENED',
    case p_action when 'VIEW' then 'Viewed' else 'Downloaded' end || ' by the recipient of disclosure package ' || v_pkg.id);
  return query select v_item.storage_bucket, v_item.storage_path, v_item.storage_version_id, v_item.verified_sha256,
    v_item.original_filename, v_item.mime_type, v_pkg.recipient_name, v_pkg.id;
end;
$$;

create or replace function worker.disclosure_manifest(p_token text, p_ip inet, p_user_agent text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_pkg public.disclosure_packages := private.package_for_token(p_token);
  v_items uuid[];
begin
  insert into public.disclosure_access_log (package_id, org_id, action, ip, user_agent)
  values (v_pkg.id, v_pkg.org_id, 'manifest', p_ip, left(p_user_agent, 500));
  select array_agg(i.evidence_id) into v_items from public.disclosure_items i where i.package_id = v_pkg.id;
  return jsonb_build_object(
    'format', 'openpinna-manifest/1',
    'generated_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'organization', (select o.name from public.organizations o where o.id = v_pkg.org_id),
    'case', (select jsonb_build_object('id', c.id, 'case_number', c.case_number, 'title', c.title) from public.cases c where c.id = v_pkg.case_id),
    'disclosure', private.package_summary(v_pkg),
    'items', private.manifest_items(v_items));
end;
$$;

-- Service functions for storage (evidence_service only) -------------------------------------------

-- Stored files whose storage legal hold differs from what the holds require. Failed attempts are
-- retried after an hour.
create or replace function worker.storage_hold_queue(p_limit int default 50)
returns table (evidence_id uuid, storage_bucket text, storage_key text, storage_version_id text, want_hold boolean)
language sql stable security definer set search_path = ''
as $$
  select e.id, e.storage_bucket, e.storage_path, e.storage_version_id, private.on_hold(e.id)
  from public.evidence_items e
  where e.status in ('verified', 'mismatch', 'failed')
    and e.storage_path is not null
    and private.on_hold(e.id) <> e.storage_hold_applied
    and (e.storage_hold_error is null or e.storage_hold_checked_at < now() - interval '1 hour')
  order by e.created_at
  limit greatest(1, least(p_limit, 500));
$$;

-- p_error set: the storage refused or does not support legal holds; nothing changes but the note.
create or replace function worker.record_storage_hold(p_evidence uuid, p_applied boolean, p_error text default null)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence for update;
  if v_item.id is null then raise exception 'no such item'; end if;
  perform set_config('openpinna.system_actor', 'storage-service', true);
  if p_error is not null then
    update public.evidence_items set storage_hold_error = left(p_error, 500), storage_hold_checked_at = now() where id = p_evidence;
  elsif p_applied is distinct from v_item.storage_hold_applied then
    update public.evidence_items set storage_hold_applied = p_applied, storage_hold_error = null, storage_hold_checked_at = now() where id = p_evidence;
    perform private.system_custody('storage-service', p_evidence, 'NOTE',
      'Storage legal hold switched ' || case when p_applied then 'on' else 'off' end || ' for the stored file'
        || coalesce(' (version ' || v_item.storage_version_id || ')', ''));
  else
    update public.evidence_items set storage_hold_error = null, storage_hold_checked_at = now() where id = p_evidence;
  end if;
  perform set_config('openpinna.system_actor', '', true);
end;
$$;

-- The file to delete for a disposal that an admin started, checked again here at the last moment.
-- If the item can no longer be disposed of, the request goes back to approved and the reason is
-- returned in blocker (no row is locked for deletion).
create or replace function worker.disposal_target(p_request uuid)
returns table (evidence_id uuid, storage_bucket text, storage_key text, storage_version_id text, blocker text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
  v_blocker text;
begin
  select * into v_req from public.disposition_requests d where d.id = p_request for update;
  if v_req.id is null or v_req.status <> 'disposing' then
    raise exception 'disposal % has not been started by an admin', p_request using errcode = 'check_violation';
  end if;
  v_blocker := (select private.disposal_blocker(v_req.evidence_id));
  if v_blocker is not null then
    update public.disposition_requests set status = 'approved', last_error = v_blocker where id = p_request;
    return query select v_req.evidence_id, null::text, null::text, null::text, v_blocker;
    return;
  end if;
  return query select e.id, e.storage_bucket, e.storage_path, e.storage_version_id, null::text from public.evidence_items e where e.id = v_req.evidence_id;
end;
$$;

-- Records the storage's answer. Success marks the item disposed and ends its chain of custody
-- with a DISPOSED event naming the request, the requester and both approvers.
create or replace function worker.record_disposal(p_request uuid, p_error text default null)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
  v_approvers text;
begin
  select * into v_req from public.disposition_requests d where d.id = p_request for update;
  if v_req.id is null or v_req.status <> 'disposing' then
    raise exception 'disposal % is not in progress', p_request;
  end if;
  if p_error is not null then
    update public.disposition_requests set status = 'approved', last_error = left(p_error, 2000) where id = p_request;
    perform private.system_custody('storage-service', v_req.evidence_id, 'NOTE',
      'Disposal ' || p_request || ' could not delete the stored file: ' || left(p_error, 1500));
    return 'approved';
  end if;
  select string_agg(a.approver::text, ', ' order by a.created_at) into v_approvers
  from public.disposition_approvals a where a.request_id = p_request and a.approve;
  perform set_config('openpinna.system_actor', 'storage-service', true);
  update public.disposition_requests set status = 'disposed', disposed_at = now(), last_error = null where id = p_request;
  update public.evidence_items set status = 'disposed' where id = v_req.evidence_id;
  perform private.system_custody('storage-service', v_req.evidence_id, 'DISPOSED',
    'Stored file deleted under disposal request ' || p_request || ' (requested by ' || v_req.requested_by
      || ', approved by ' || v_approvers || ', carried out by ' || v_req.disposing_by || ')');
  perform set_config('openpinna.system_actor', '', true);
  return 'disposed';
end;
$$;

-- Audit triggers for the new tables -------------------------------------------------------------

create trigger audit_retention_policies after insert or update or delete on public.retention_policies
for each row execute function private.write_audit();
create trigger audit_legal_holds after insert or update or delete on public.legal_holds
for each row execute function private.write_audit();
create trigger audit_disposition_requests after insert or update or delete on public.disposition_requests
for each row execute function private.write_audit();
create trigger audit_disposition_approvals after insert or update or delete on public.disposition_approvals
for each row execute function private.write_audit();
create trigger audit_disclosure_packages after insert or update or delete on public.disclosure_packages
for each row execute function private.write_audit();

-- Grants -----------------------------------------------------------------------------------------

revoke all on function public.place_legal_hold(uuid, uuid, text, text) from public, anon;
revoke all on function public.release_legal_hold(uuid, text) from public, anon;
revoke all on function public.set_case_retention(uuid, uuid) from public, anon;
revoke all on function public.retention_status(uuid) from public, anon;
revoke all on function public.request_disposition(uuid, text) from public, anon;
revoke all on function public.decide_disposition(uuid, boolean, text) from public, anon;
revoke all on function public.cancel_disposition(uuid, text) from public, anon;
revoke all on function public.authorize_disposal(uuid) from public, anon;
revoke all on function public.create_disclosure_package(uuid, text, text, text, text, text, timestamptz, uuid[]) from public, anon;
revoke all on function public.revoke_disclosure_package(uuid, text) from public, anon;
revoke all on function public.evidence_manifest(uuid, uuid[]) from public, anon;
grant execute on function public.place_legal_hold(uuid, uuid, text, text) to authenticated;
grant execute on function public.release_legal_hold(uuid, text) to authenticated;
grant execute on function public.set_case_retention(uuid, uuid) to authenticated;
grant execute on function public.retention_status(uuid) to authenticated;
grant execute on function public.request_disposition(uuid, text) to authenticated;
grant execute on function public.decide_disposition(uuid, boolean, text) to authenticated;
grant execute on function public.cancel_disposition(uuid, text) to authenticated;
grant execute on function public.authorize_disposal(uuid) to authenticated;
grant execute on function public.create_disclosure_package(uuid, text, text, text, text, text, timestamptz, uuid[]) to authenticated;
grant execute on function public.revoke_disclosure_package(uuid, text) to authenticated;
grant execute on function public.evidence_manifest(uuid, uuid[]) to authenticated;

revoke all on function worker.disclosure_open(text, inet, text) from public, anon, authenticated;
revoke all on function worker.disclosure_file(text, uuid, text, inet, text) from public, anon, authenticated;
revoke all on function worker.disclosure_manifest(text, inet, text) from public, anon, authenticated;
revoke all on function worker.storage_hold_queue(int) from public, anon, authenticated;
revoke all on function worker.record_storage_hold(uuid, boolean, text) from public, anon, authenticated;
revoke all on function worker.disposal_target(uuid) from public, anon, authenticated;
revoke all on function worker.record_disposal(uuid, text) from public, anon, authenticated;
grant execute on function worker.disclosure_open(text, inet, text) to evidence_service, service_role;
grant execute on function worker.disclosure_file(text, uuid, text, inet, text) to evidence_service, service_role;
grant execute on function worker.disclosure_manifest(text, inet, text) to evidence_service, service_role;
grant execute on function worker.storage_hold_queue(int) to evidence_service, service_role;
grant execute on function worker.record_storage_hold(uuid, boolean, text) to evidence_service, service_role;
grant execute on function worker.disposal_target(uuid) to evidence_service, service_role;
grant execute on function worker.record_disposal(uuid, text) to evidence_service, service_role;
