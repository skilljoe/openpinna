-- OpenPinna Evidence System: invite-only access, roles, chain of custody, audit log.
--
-- Access model
--   * Accounts are created by invitation only (sign-ups disabled in Auth settings).
--   * Authorization comes from public.memberships (role per organization), never
--     from user_metadata, which users can edit themselves.
--   * Evidence data requires an MFA-verified session (aal2).
--   * Chain-of-custody and audit records are append-only: no UPDATE or DELETE
--     for any client role.
--   * Contact inquiries and access requests are written only by server code
--     using the service role. No client role can read or write them.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Types ----------------------------------------------------------------------

create type public.member_role as enum ('viewer', 'investigator', 'auditor', 'admin');
create type public.custody_action as enum (
  'UPLOAD_VERIFIED', 'VIEW', 'DOWNLOAD', 'TAG_UPDATE', 'SHARE', 'EXPORT', 'SEAL'
);

-- Organizations and memberships --------------------------------------------

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 200),
  jurisdiction text,
  created_at timestamptz not null default now()
);

create table public.memberships (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'viewer',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user_idx on public.memberships(user_id);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text check (length(full_name) <= 200),
  created_at timestamptz not null default now()
);

-- Helper functions (private schema, not exposed through the API) -----------

create or replace function private.is_member(p_org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = (select auth.uid())
  );
$$;

create or replace function private.has_role(p_org uuid, p_roles public.member_role[])
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = p_org
      and m.user_id = (select auth.uid())
      and m.role = any (p_roles)
  );
$$;

create or replace function private.mfa_verified()
returns boolean
language sql stable set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2';
$$;

revoke all on function private.is_member(uuid) from public;
revoke all on function private.has_role(uuid, public.member_role[]) from public;
revoke all on function private.mfa_verified() from public;
grant usage on schema private to authenticated;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.has_role(uuid, public.member_role[]) to authenticated;
grant execute on function private.mfa_verified() to authenticated;

-- Evidence and chain of custody ---------------------------------------------

create table public.evidence_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  title text not null check (length(title) between 1 and 300),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now()
);
create index evidence_items_org_idx on public.evidence_items(org_id);

create table public.custody_events (
  sequence bigint generated always as identity primary key,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  actor_id uuid not null default auth.uid() references auth.users(id),
  action public.custody_action not null,
  note text check (length(note) <= 2000),
  prev_hash text,
  hash_signature text not null,
  created_at timestamptz not null default now()
);
create index custody_events_evidence_idx on public.custody_events(evidence_id, sequence);

-- Each custody event is hash-chained to the previous event for the same item,
-- so any later tampering with history is detectable.
create or replace function private.chain_custody_event()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_prev text;
  v_item_org uuid;
begin
  select e.org_id into v_item_org from public.evidence_items e where e.id = new.evidence_id;
  if v_item_org is null or v_item_org <> new.org_id then
    raise exception 'evidence item does not belong to this organization';
  end if;

  -- Serialize writers per evidence item so the chain cannot fork.
  perform pg_advisory_xact_lock(hashtext(new.evidence_id::text));

  select c.hash_signature into v_prev
  from public.custody_events c
  where c.evidence_id = new.evidence_id
  order by c.sequence desc
  limit 1;

  new.actor_id := (select auth.uid());
  new.created_at := now();
  new.prev_hash := v_prev;
  new.hash_signature := encode(
    extensions.digest(
      coalesce(v_prev, '') || '|' || new.evidence_id::text || '|' || new.actor_id::text
        || '|' || new.action::text || '|' || coalesce(new.note, '') || '|' || new.created_at::text,
      'sha256'),
    'hex');
  return new;
end;
$$;

create trigger custody_events_chain
before insert on public.custody_events
for each row execute function private.chain_custody_event();

-- Audit log -----------------------------------------------------------------

create table public.audit_log (
  id bigint generated always as identity primary key,
  org_id uuid references public.organizations(id) on delete set null,
  actor_id uuid,
  action text not null,
  target_table text not null,
  target_id text,
  created_at timestamptz not null default now()
);
create index audit_log_org_idx on public.audit_log(org_id, created_at desc);

create or replace function private.write_audit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(coalesce(new, old));
begin
  insert into public.audit_log (org_id, actor_id, action, target_table, target_id)
  values (
    nullif(v_row ->> 'org_id', '')::uuid,
    (select auth.uid()),
    tg_op,
    tg_table_name,
    coalesce(v_row ->> 'id', v_row ->> 'sequence', v_row ->> 'user_id')
  );
  return coalesce(new, old);
end;
$$;

create trigger audit_evidence_items after insert or update or delete on public.evidence_items
for each row execute function private.write_audit();
create trigger audit_custody_events after insert on public.custody_events
for each row execute function private.write_audit();
create trigger audit_memberships after insert or update or delete on public.memberships
for each row execute function private.write_audit();

-- Server-only tables: contact inquiries and access requests -----------------

create table public.inquiries (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 320),
  organization text check (length(organization) <= 200),
  phone text check (length(phone) <= 50),
  message text not null check (length(message) between 1 and 5000),
  source_ip_hash text,
  created_at timestamptz not null default now()
);

create table public.access_requests (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 320),
  organization text not null check (length(organization) between 2 and 200),
  role_title text check (length(role_title) <= 200),
  reason text check (length(reason) <= 2000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  created_at timestamptz not null default now()
);

-- Row level security --------------------------------------------------------

alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.profiles enable row level security;
alter table public.evidence_items enable row level security;
alter table public.custody_events enable row level security;
alter table public.audit_log enable row level security;
alter table public.inquiries enable row level security;
alter table public.access_requests enable row level security;

-- Client roles get only the privileges the policies below need.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.organizations, public.memberships to authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert on public.evidence_items, public.custody_events to authenticated;
grant select on public.audit_log to authenticated;
grant usage on all sequences in schema public to authenticated;
-- inquiries and access_requests: no grants to anon or authenticated at all.

create policy "members see their organizations" on public.organizations
for select to authenticated
using ( (select private.is_member(id)) );

create policy "see own memberships, admins see their org" on public.memberships
for select to authenticated
using ( user_id = (select auth.uid()) or (select private.has_role(org_id, array['admin']::public.member_role[])) );

create policy "read own profile" on public.profiles
for select to authenticated
using ( id = (select auth.uid()) );

create policy "update own profile" on public.profiles
for update to authenticated
using ( id = (select auth.uid()) )
with check ( id = (select auth.uid()) );

create policy "members read evidence with MFA" on public.evidence_items
for select to authenticated
using ( (select private.mfa_verified()) and (select private.is_member(org_id)) );

create policy "investigators add evidence with MFA" on public.evidence_items
for insert to authenticated
with check (
  (select private.mfa_verified())
  and (select private.has_role(org_id, array['investigator','admin']::public.member_role[]))
  and created_by = (select auth.uid())
);

create policy "members read custody with MFA" on public.custody_events
for select to authenticated
using ( (select private.mfa_verified()) and (select private.is_member(org_id)) );

create policy "members record custody with MFA" on public.custody_events
for insert to authenticated
with check (
  (select private.mfa_verified())
  and (select private.has_role(org_id, array['investigator','auditor','admin']::public.member_role[]))
);

create policy "auditors and admins read audit log with MFA" on public.audit_log
for select to authenticated
using (
  (select private.mfa_verified())
  and (select private.has_role(org_id, array['auditor','admin']::public.member_role[]))
);

-- Create a profile row for each invited user.
create or replace function private.handle_new_user()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function private.handle_new_user();
