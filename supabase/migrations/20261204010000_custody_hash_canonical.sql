-- Custody hashes: make every input canonical so anyone holding the rows can recompute them.
-- The timestamp is now hashed as fixed UTC text (2026-12-04T15:04:05.123456Z), so the result
-- no longer depends on the database session's time zone or date style. Every custody event
-- still needs a signed-in actor (actor_id is not null), so each one stays attributable.
-- The browser workspace recomputes the same string with Web Crypto (see evidenceApi.ts).

create or replace function private.custody_hash_input(
  p_prev text, p_evidence uuid, p_actor uuid, p_action text, p_note text, p_at timestamptz)
returns text
language sql immutable set search_path = ''
as $$
  select coalesce(p_prev, '') || '|' || p_evidence::text || '|' || coalesce(p_actor::text, '')
    || '|' || p_action || '|' || coalesce(p_note, '') || '|'
    || to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;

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
      private.custody_hash_input(v_prev, new.evidence_id, new.actor_id, new.action::text, new.note, new.created_at),
      'sha256'),
    'hex');
  return new;
end;
$$;

revoke all on function private.custody_hash_input(text, uuid, uuid, text, text, timestamptz) from public;

-- Names in the custody history ----------------------------------------------
-- A reviewer should see who handled an item, not a bare user id. Members who have
-- completed two-step sign-in may read the names of people in their own organizations,
-- and nobody else's.

create or replace function private.shares_org(p_user uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships mine
    join public.memberships theirs on theirs.org_id = mine.org_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = p_user
  );
$$;

revoke all on function private.shares_org(uuid) from public;
grant execute on function private.shares_org(uuid) to authenticated;

create policy "colleagues read names with MFA" on public.profiles
for select to authenticated
using ( (select private.mfa_verified()) and (select private.shares_org(id)) );

-- Every access is recorded --------------------------------------------------
-- Viewers could read evidence but not write custody events, so their views went
-- unrecorded. Any member who has completed two-step sign-in may now record a VIEW of
-- their own organization's evidence; every other action still needs an investigator,
-- auditor or admin. The trigger always sets the actor to the signed-in user.

drop policy "members record custody with MFA" on public.custody_events;

create policy "members record custody with MFA" on public.custody_events
for insert to authenticated
with check (
  (select private.mfa_verified())
  and (
    (action = 'VIEW' and (select private.is_member(org_id)))
    or (select private.has_role(org_id, array['investigator','auditor','admin']::public.member_role[]))
  )
);
