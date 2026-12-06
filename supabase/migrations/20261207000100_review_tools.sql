-- Review tools, part 2 of 2: viewers, redaction, transcription and search.
--
-- What this adds
--   * Media jobs. When an item passes its integrity check, the database queues work for the media
--     worker (services/media-worker): a browser-playable copy and a thumbnail for video, audio and
--     images, and the text of PDFs and text files for search. Members queue transcriptions and
--     redactions. The worker downloads the exact verified version of the original, re-checks its
--     SHA-256 before doing anything, and can only record results through worker.* functions.
--   * Derived files. Every file made from an original (playback copy, thumbnail, redacted copy) is
--     a separate object with its own SHA-256 and the SHA-256 of the original it was made from, and
--     its creation is a custody event on the original. The original is never modified.
--   * Redaction. A redaction is a written specification (boxes on video frames, images or PDF
--     pages, and muted or toned audio ranges) that a member drafts and then asks the worker to
--     render. Rendering always produces a new file; the specification, its SHA-256 and the new
--     file's SHA-256 are recorded in the original's chain of custody, so anyone can tell exactly
--     what was removed from which original. A rendered redaction can be disclosed instead of the
--     original.
--   * Transcripts in English and French. Machine transcripts record the engine, the model and the
--     model file's SHA-256, and are labelled as not reviewed. A person's correction is saved as a
--     new version; earlier versions are kept.
--   * Search across transcripts, document text, notes and item titles, accent-insensitive, with
--     English and French word forms. Results are limited to items the member can open.
--   * Disposal also deletes derived files, transcript text and search text, so nothing of a
--     disposed item stays readable. Disclosure packages can carry redacted copies, and manifests
--     (format openpinna-manifest/2) describe each redacted copy and the specification behind it.
--
-- Changes to existing data: items that are already verified get their playback-copy and text jobs
-- queued once (see the end of this file). No existing row is changed or deleted.

-- Search configuration ------------------------------------------------------------------

create extension if not exists unaccent with schema extensions;

create text search configuration private.simple_unaccent (copy = pg_catalog.simple);
alter text search configuration private.simple_unaccent
  alter mapping for hword, hword_part, word with extensions.unaccent, simple;
create text search configuration private.english_unaccent (copy = pg_catalog.english);
alter text search configuration private.english_unaccent
  alter mapping for hword, hword_part, word with extensions.unaccent, english_stem;
create text search configuration private.french_unaccent (copy = pg_catalog.french);
alter text search configuration private.french_unaccent
  alter mapping for hword, hword_part, word with extensions.unaccent, french_stem;

-- Text of unknown language is indexed three ways (exact words without accents, English forms,
-- French forms), so a search in either language finds it.
create or replace function private.search_tsv(p_text text)
returns tsvector
language sql immutable parallel safe set search_path = ''
as $$
  select to_tsvector('private.simple_unaccent'::regconfig, coalesce(p_text, ''))
      || to_tsvector('private.english_unaccent'::regconfig, coalesce(p_text, ''))
      || to_tsvector('private.french_unaccent'::regconfig, coalesce(p_text, ''));
$$;
revoke all on function private.search_tsv(text) from public;
-- Members add notes directly (custody_events policy), and the notes index evaluates this function.
grant execute on function private.search_tsv(text) to authenticated;

create or replace function private.search_query(p_query text)
returns tsquery
language sql immutable parallel safe set search_path = ''
as $$
  select websearch_to_tsquery('private.simple_unaccent'::regconfig, coalesce(p_query, ''))
      || websearch_to_tsquery('private.english_unaccent'::regconfig, coalesce(p_query, ''))
      || websearch_to_tsquery('private.french_unaccent'::regconfig, coalesce(p_query, ''));
$$;
revoke all on function private.search_query(text) from public;

-- The media worker's role ----------------------------------------------------------------
-- Deployment: create a login role for the worker and `grant media_worker to <it>`. It can claim
-- media jobs and record their results, nothing else.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'media_worker') then
    create role media_worker nologin;
  end if;
end $$;
grant usage on schema worker to media_worker;

-- Redactions (created before derived files, which point back at them) ---------------------

create table public.redactions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  title text not null check (length(title) between 1 and 200),
  purpose text not null check (length(purpose) between 5 and 2000),
  spec jsonb not null,
  spec_sha256 text check (spec_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'draft' check (status in ('draft', 'queued', 'rendering', 'ready', 'failed', 'discarded')),
  derivative_id uuid,
  last_error text check (length(last_error) <= 2000),
  discard_reason text check (length(discard_reason) <= 2000),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  rendered_at timestamptz,
  check ((status = 'ready') = (derivative_id is not null))
);
create index redactions_evidence_idx on public.redactions(evidence_id, created_at desc);
create index redactions_org_idx on public.redactions(org_id);
create index redactions_created_by_idx on public.redactions(created_by);
create index redactions_updated_by_idx on public.redactions(updated_by);
comment on column public.redactions.spec is
  'What to remove, in coordinates relative to the frame or page (0 to 1). See shared/media/spec.ts for the format.';
comment on column public.redactions.spec_sha256 is
  'SHA-256 of the canonical JSON of spec (keys sorted, no spaces), recorded when the redacted copy is rendered.';

-- Derived files ------------------------------------------------------------------------------

create table public.derivatives (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  kind text not null check (kind in ('proxy', 'thumbnail', 'redacted')),
  redaction_id uuid references public.redactions(id) on delete restrict,
  storage_bucket text not null,
  storage_key text not null unique,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check (size_bytes > 0),
  mime_type text not null check (length(mime_type) <= 255),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  details jsonb check (octet_length(details::text) <= 16384),
  created_at timestamptz not null default now(),
  disposed_at timestamptz,
  check ((kind = 'redacted') = (redaction_id is not null))
);
create index derivatives_evidence_idx on public.derivatives(evidence_id, kind, created_at desc);
create index derivatives_org_idx on public.derivatives(org_id);
create index derivatives_redaction_idx on public.derivatives(redaction_id);
comment on column public.derivatives.source_sha256 is 'Verified SHA-256 of the original this file was made from.';
comment on column public.derivatives.storage_key is 'Object key. Never exposed to clients; reached through open_in_viewer() or record_derivative_access().';

alter table public.redactions add constraint redactions_derivative_fk
  foreign key (derivative_id) references public.derivatives(id) on delete restrict;
create index redactions_derivative_idx on public.redactions(derivative_id);

-- What the worker learned about a file: duration, size, codecs, page count, and audio peaks for
-- the waveform display.
create table public.media_info (
  evidence_id uuid primary key references public.evidence_items(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  container text check (length(container) <= 200),
  duration_seconds numeric check (duration_seconds >= 0),
  width int check (width > 0),
  height int check (height > 0),
  frame_rate numeric check (frame_rate > 0),
  video_codec text check (length(video_codec) <= 100),
  audio_codec text check (length(audio_codec) <= 100),
  audio_channels int check (audio_channels >= 0),
  sample_rate int check (sample_rate > 0),
  page_count int check (page_count >= 0),
  waveform jsonb check (jsonb_typeof(waveform) = 'array' and jsonb_array_length(waveform) <= 4000),
  details jsonb check (octet_length(details::text) <= 65536),
  probed_at timestamptz not null default now()
);
create index media_info_org_idx on public.media_info(org_id);

-- Transcripts ------------------------------------------------------------------------------------

create table public.transcripts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  version int not null check (version >= 1),
  language text not null check (language in ('en', 'fr')),
  source text not null check (source in ('machine', 'human')),
  engine text check (length(engine) <= 200),
  model text check (length(model) <= 200),
  model_sha256 text check (model_sha256 ~ '^[0-9a-f]{64}$'),
  based_on uuid references public.transcripts(id) on delete restrict,
  segment_count int not null default 0,
  text_sha256 text check (text_sha256 ~ '^[0-9a-f]{64}$'),
  note text check (length(note) <= 2000),
  requested_by uuid references auth.users(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  superseded_at timestamptz,
  text_deleted_at timestamptz,
  unique (evidence_id, version),
  check ((source = 'machine') = (engine is not null and created_by is null)),
  check (source = 'machine' or created_by is not null)
);
create index transcripts_current_idx on public.transcripts(evidence_id) where superseded_at is null;
create index transcripts_org_idx on public.transcripts(org_id);
create index transcripts_based_on_idx on public.transcripts(based_on);
create index transcripts_created_by_idx on public.transcripts(created_by);
create index transcripts_requested_by_idx on public.transcripts(requested_by);

create table public.transcript_segments (
  id bigint generated always as identity primary key,
  transcript_id uuid not null references public.transcripts(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  idx int not null check (idx >= 0),
  language text not null check (language in ('en', 'fr')),
  start_ms int not null check (start_ms >= 0),
  end_ms int not null,
  speaker text check (length(speaker) <= 100),
  text text not null check (length(text) <= 5000),
  confidence real check (confidence between 0 and 1),
  words jsonb check (jsonb_typeof(words) = 'array'),
  tsv tsvector generated always as (
    case language when 'fr' then to_tsvector('private.french_unaccent'::regconfig, text)
                  else to_tsvector('private.english_unaccent'::regconfig, text) end
    || to_tsvector('private.simple_unaccent'::regconfig, text)) stored,
  unique (transcript_id, idx),
  check (end_ms >= start_ms)
);
create index transcript_segments_tsv_idx on public.transcript_segments using gin (tsv);
create index transcript_segments_evidence_idx on public.transcript_segments(evidence_id);
create index transcript_segments_org_idx on public.transcript_segments(org_id);

-- Document text (PDF text layer, or OCR where a page has none) -----------------------------------

create table public.document_texts (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete restrict,
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  page int not null check (page >= 1),
  method text not null check (method in ('text-layer', 'ocr', 'plain-text')),
  text text not null check (length(text) <= 200000),
  tsv tsvector generated always as (private.search_tsv(text)) stored,
  unique (evidence_id, page)
);
create index document_texts_tsv_idx on public.document_texts using gin (tsv);
create index document_texts_org_idx on public.document_texts(org_id);

-- Notes written in the chain of custody are searchable too.
create index custody_events_note_search_idx on public.custody_events using gin (private.search_tsv(note)) where action = 'NOTE';

-- Media jobs ---------------------------------------------------------------------------------------

create table private.media_jobs (
  id uuid primary key default gen_random_uuid(),
  evidence_id uuid not null references public.evidence_items(id) on delete restrict,
  org_id uuid not null references public.organizations(id) on delete restrict,
  kind text not null check (kind in ('proxy', 'extract_text', 'transcribe', 'redact')),
  params jsonb not null default '{}'::jsonb,
  redaction_id uuid references public.redactions(id) on delete restrict,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  attempts int not null default 0,
  claim uuid,
  last_error text,
  locked_at timestamptz,
  requested_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((kind = 'redact') = (redaction_id is not null))
);
create unique index media_jobs_one_open_per_kind on private.media_jobs(evidence_id, kind)
  where status in ('queued', 'running') and kind <> 'redact';
create unique index media_jobs_one_open_per_redaction on private.media_jobs(redaction_id)
  where status in ('queued', 'running');
create index media_jobs_ready_idx on private.media_jobs(created_at) where status in ('queued', 'running');
create index media_jobs_evidence_idx on private.media_jobs(evidence_id);
revoke all on private.media_jobs from public, anon, authenticated;

-- Queues the automatic work for an item that has just passed its integrity check.
create or replace function private.queue_automatic_media_jobs(p_evidence uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null or v_item.status <> 'verified' then return; end if;
  if v_item.kind in ('video', 'audio', 'image')
     and not exists (select 1 from private.media_jobs j where j.evidence_id = p_evidence and j.kind = 'proxy' and j.status in ('queued', 'running', 'done')) then
    insert into private.media_jobs (evidence_id, org_id, kind) values (p_evidence, v_item.org_id, 'proxy');
  end if;
  if (v_item.kind = 'document' or lower(coalesce(v_item.mime_type, '')) in ('application/pdf', 'text/plain'))
     and not exists (select 1 from private.media_jobs j where j.evidence_id = p_evidence and j.kind = 'extract_text' and j.status in ('queued', 'running', 'done')) then
    insert into private.media_jobs (evidence_id, org_id, kind) values (p_evidence, v_item.org_id, 'extract_text');
  end if;
  perform pg_notify('media_jobs', p_evidence::text);
end;
$$;
revoke all on function private.queue_automatic_media_jobs(uuid) from public;

create or replace function private.on_evidence_verified()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.queue_automatic_media_jobs(new.id);
  return new;
end;
$$;
revoke all on function private.on_evidence_verified() from public;
create trigger evidence_items_media_jobs after update of status on public.evidence_items
for each row when (new.status = 'verified' and old.status is distinct from 'verified')
execute function private.on_evidence_verified();

-- Helpers ------------------------------------------------------------------------------------------

-- An item whose stored file may still be processed: verified, and no disposal under way. Locks the
-- item, so a disposal that starts listing derived files waits for any result being recorded.
create or replace function private.live_item(p_evidence uuid)
returns public.evidence_items
language plpgsql security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence for update;
  if v_item.id is null or v_item.status <> 'verified' then
    raise exception 'this item is not available for processing (status: %)', coalesce(v_item.status::text, 'missing') using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.disposition_requests d where d.evidence_id = p_evidence and d.status in ('disposing', 'disposed')) then
    raise exception 'this item is being disposed of' using errcode = 'check_violation';
  end if;
  return v_item;
end;
$$;
revoke all on function private.live_item(uuid) from public;

-- Why a redaction specification is not acceptable for an item, or null when it is. The same rules
-- are in shared/media/spec.ts, which the editor uses to explain problems before saving; this
-- function is the one that decides.
create or replace function private.redaction_spec_problem(p_spec jsonb, p_kind public.evidence_kind, p_mime text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v_box jsonb;
  v_kf jsonb;
  v_range jsonb;
  v_prev_t numeric;
  v_total int := 0;
  v_n int;
  v_k text;
  v_visual boolean := p_kind in ('video', 'image', 'document');
  v_timed boolean := p_kind in ('video', 'audio');
begin
  if jsonb_typeof(p_spec) is distinct from 'object' then return 'the specification must be an object'; end if;
  for v_k in select jsonb_object_keys(p_spec) loop
    if v_k not in ('version', 'boxes', 'audio') then return format('unknown field "%s"', v_k); end if;
  end loop;
  if p_spec -> 'version' is distinct from '1'::jsonb then return 'version must be 1'; end if;
  if p_kind not in ('video', 'audio', 'image', 'document') then return 'only video, audio, images and PDF documents can be redacted'; end if;
  if p_kind = 'document' and lower(coalesce(p_mime, '')) <> 'application/pdf' then return 'only PDF documents can be redacted'; end if;
  if jsonb_typeof(coalesce(p_spec -> 'boxes', '[]'::jsonb)) <> 'array' then return 'boxes must be a list'; end if;
  if jsonb_typeof(coalesce(p_spec -> 'audio', '[]'::jsonb)) <> 'array' then return 'audio must be a list'; end if;
  if jsonb_array_length(coalesce(p_spec -> 'boxes', '[]'::jsonb)) > 500 then return 'at most 500 boxes'; end if;
  if jsonb_array_length(coalesce(p_spec -> 'audio', '[]'::jsonb)) > 1000 then return 'at most 1000 audio ranges'; end if;
  if jsonb_array_length(coalesce(p_spec -> 'boxes', '[]'::jsonb)) + jsonb_array_length(coalesce(p_spec -> 'audio', '[]'::jsonb)) = 0 then
    return 'the redaction removes nothing: add a box or an audio range';
  end if;
  if not v_visual and jsonb_array_length(coalesce(p_spec -> 'boxes', '[]'::jsonb)) > 0 then return 'audio files cannot have boxes'; end if;
  if not v_timed and jsonb_array_length(coalesce(p_spec -> 'audio', '[]'::jsonb)) > 0 then return 'only video and audio can have audio ranges'; end if;

  for v_box in select value from jsonb_array_elements(coalesce(p_spec -> 'boxes', '[]'::jsonb)) loop
    if jsonb_typeof(v_box) is distinct from 'object' then return 'each box must be an object'; end if;
    for v_k in select jsonb_object_keys(v_box) loop
      if v_k not in ('id', 'label', 'source', 'page', 'start', 'end', 'keyframes') then return format('unknown box field "%s"', v_k); end if;
    end loop;
    if jsonb_typeof(v_box -> 'id') is distinct from 'string' or length(v_box ->> 'id') not between 1 and 64 then return 'each box needs an id of 1 to 64 characters'; end if;
    if coalesce(v_box ->> 'label', '') not in ('face', 'plate', 'screen', 'person', 'document', 'other') then
      return format('box %s: label must be face, plate, screen, person, document or other', v_box ->> 'id');
    end if;
    if coalesce(v_box ->> 'source', '') not in ('manual', 'detected') then return format('box %s: source must be manual or detected', v_box ->> 'id'); end if;
    if jsonb_typeof(v_box -> 'keyframes') is distinct from 'array' then return format('box %s: keyframes must be a list', v_box ->> 'id'); end if;
    v_n := jsonb_array_length(v_box -> 'keyframes');
    if v_n < 1 or v_n > 2000 then return format('box %s: between 1 and 2000 keyframes', v_box ->> 'id'); end if;
    v_total := v_total + v_n;
    if v_total > 20000 then return 'at most 20000 keyframes in all'; end if;
    if p_kind = 'document' then
      if jsonb_typeof(v_box -> 'page') is distinct from 'number' or (v_box ->> 'page')::numeric <> trunc((v_box ->> 'page')::numeric)
         or (v_box ->> 'page')::numeric not between 1 and 10000 then
        return format('box %s: page must be a whole number from 1', v_box ->> 'id');
      end if;
    elsif v_box ? 'page' then
      return format('box %s: only PDF boxes have a page', v_box ->> 'id');
    end if;
    if p_kind = 'video' then
      if jsonb_typeof(v_box -> 'start') is distinct from 'number' or jsonb_typeof(v_box -> 'end') is distinct from 'number'
         or (v_box ->> 'start')::numeric < 0 or (v_box ->> 'end')::numeric > 86400
         or (v_box ->> 'end')::numeric <= (v_box ->> 'start')::numeric then
        return format('box %s: start and end must be seconds, with end after start', v_box ->> 'id');
      end if;
    else
      if v_box ? 'start' or v_box ? 'end' then return format('box %s: only video boxes have start and end', v_box ->> 'id'); end if;
      if v_n <> 1 then return format('box %s: a box on an image or page has exactly one position', v_box ->> 'id'); end if;
    end if;
    v_prev_t := null;
    for v_kf in select value from jsonb_array_elements(v_box -> 'keyframes') loop
      if jsonb_typeof(v_kf) is distinct from 'object' then return format('box %s: each keyframe must be an object', v_box ->> 'id'); end if;
      for v_k in select jsonb_object_keys(v_kf) loop
        if v_k not in ('t', 'x', 'y', 'w', 'h') then return format('box %s: unknown keyframe field "%s"', v_box ->> 'id', v_k); end if;
      end loop;
      if jsonb_typeof(v_kf -> 'x') is distinct from 'number' or jsonb_typeof(v_kf -> 'y') is distinct from 'number'
         or jsonb_typeof(v_kf -> 'w') is distinct from 'number' or jsonb_typeof(v_kf -> 'h') is distinct from 'number' then
        return format('box %s: x, y, w and h must be numbers', v_box ->> 'id');
      end if;
      if (v_kf ->> 'x')::numeric < 0 or (v_kf ->> 'y')::numeric < 0
         or (v_kf ->> 'w')::numeric <= 0 or (v_kf ->> 'h')::numeric <= 0
         or (v_kf ->> 'x')::numeric + (v_kf ->> 'w')::numeric > 1.000001
         or (v_kf ->> 'y')::numeric + (v_kf ->> 'h')::numeric > 1.000001 then
        return format('box %s: a box must lie inside the frame (x, y, w, h between 0 and 1)', v_box ->> 'id');
      end if;
      if p_kind = 'video' then
        if jsonb_typeof(v_kf -> 't') is distinct from 'number' then return format('box %s: video keyframes need a time t', v_box ->> 'id'); end if;
        if (v_kf ->> 't')::numeric < (v_box ->> 'start')::numeric or (v_kf ->> 't')::numeric > (v_box ->> 'end')::numeric then
          return format('box %s: keyframe times must lie between the box start and end', v_box ->> 'id');
        end if;
        if v_prev_t is not null and (v_kf ->> 't')::numeric <= v_prev_t then
          return format('box %s: keyframe times must increase', v_box ->> 'id');
        end if;
        v_prev_t := (v_kf ->> 't')::numeric;
      elsif v_kf ? 't' then
        return format('box %s: only video keyframes have a time', v_box ->> 'id');
      end if;
    end loop;
  end loop;

  for v_range in select value from jsonb_array_elements(coalesce(p_spec -> 'audio', '[]'::jsonb)) loop
    if jsonb_typeof(v_range) is distinct from 'object' then return 'each audio range must be an object'; end if;
    for v_k in select jsonb_object_keys(v_range) loop
      if v_k not in ('start', 'end', 'mode') then return format('unknown audio range field "%s"', v_k); end if;
    end loop;
    if jsonb_typeof(v_range -> 'start') is distinct from 'number' or jsonb_typeof(v_range -> 'end') is distinct from 'number'
       or (v_range ->> 'start')::numeric < 0 or (v_range ->> 'end')::numeric > 86400
       or (v_range ->> 'end')::numeric <= (v_range ->> 'start')::numeric then
      return 'each audio range needs start and end in seconds, with end after start';
    end if;
    if coalesce(v_range ->> 'mode', '') not in ('mute', 'tone') then return 'an audio range mode must be mute or tone'; end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.redaction_spec_problem(jsonb, public.evidence_kind, text) from public;

-- Validates transcript segments: [{start_ms, end_ms, text, confidence?, speaker?, words?}, ...].
create or replace function private.transcript_segments_problem(p_segments jsonb)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v_seg jsonb;
  v_k text;
begin
  if jsonb_typeof(p_segments) is distinct from 'array' then return 'segments must be a list'; end if;
  if jsonb_array_length(p_segments) > 20000 then return 'at most 20000 segments'; end if;
  for v_seg in select value from jsonb_array_elements(p_segments) loop
    if jsonb_typeof(v_seg) is distinct from 'object' then return 'each segment must be an object'; end if;
    for v_k in select jsonb_object_keys(v_seg) loop
      if v_k not in ('start_ms', 'end_ms', 'text', 'confidence', 'speaker', 'words') then return format('unknown segment field "%s"', v_k); end if;
    end loop;
    if jsonb_typeof(v_seg -> 'start_ms') is distinct from 'number' or jsonb_typeof(v_seg -> 'end_ms') is distinct from 'number'
       or (v_seg ->> 'start_ms')::numeric <> trunc((v_seg ->> 'start_ms')::numeric)
       or (v_seg ->> 'end_ms')::numeric <> trunc((v_seg ->> 'end_ms')::numeric)
       or (v_seg ->> 'start_ms')::numeric < 0 or (v_seg ->> 'end_ms')::numeric < (v_seg ->> 'start_ms')::numeric
       or (v_seg ->> 'end_ms')::numeric > 86400000 then
      return 'each segment needs whole-millisecond start_ms and end_ms, with end_ms not before start_ms';
    end if;
    if jsonb_typeof(v_seg -> 'text') is distinct from 'string' or length(v_seg ->> 'text') > 5000 then return 'each segment needs text of at most 5000 characters'; end if;
    if v_seg ? 'confidence' and jsonb_typeof(v_seg -> 'confidence') is distinct from 'null'
       and (jsonb_typeof(v_seg -> 'confidence') is distinct from 'number' or (v_seg ->> 'confidence')::numeric not between 0 and 1) then
      return 'confidence must be a number between 0 and 1';
    end if;
    if v_seg ? 'speaker' and jsonb_typeof(v_seg -> 'speaker') not in ('null', 'string') then return 'speaker must be text'; end if;
    if length(v_seg ->> 'speaker') > 100 then return 'speaker must be at most 100 characters'; end if;
    if v_seg ? 'words' and jsonb_typeof(v_seg -> 'words') not in ('null', 'array') then return 'words must be a list'; end if;
    if jsonb_typeof(v_seg -> 'words') = 'array' and jsonb_array_length(v_seg -> 'words') > 1000 then return 'at most 1000 words per segment'; end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.transcript_segments_problem(jsonb) from public;

-- Writes a transcript's segments and returns (count, text SHA-256). The text hash covers each
-- segment's times and words, one line per segment: "<start_ms>-<end_ms>:<text>".
create or replace function private.write_segments(p_transcript uuid, p_segments jsonb)
returns table (segment_count int, text_sha256 text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_t public.transcripts;
begin
  select * into v_t from public.transcripts t where t.id = p_transcript;
  insert into public.transcript_segments (transcript_id, org_id, evidence_id, idx, language, start_ms, end_ms, speaker, text, confidence, words)
  select v_t.id, v_t.org_id, v_t.evidence_id, (s.ord - 1)::int, v_t.language, (s.value ->> 'start_ms')::int, (s.value ->> 'end_ms')::int,
    nullif(s.value ->> 'speaker', ''), s.value ->> 'text', (s.value ->> 'confidence')::real,
    case when jsonb_typeof(s.value -> 'words') = 'array' then s.value -> 'words' end
  from jsonb_array_elements(p_segments) with ordinality s(value, ord);
  return query
  select count(*)::int,
    encode(extensions.digest(coalesce(string_agg(g.start_ms || '-' || g.end_ms || ':' || g.text, E'\n' order by g.idx), ''), 'sha256'), 'hex')
  from public.transcript_segments g where g.transcript_id = p_transcript;
end;
$$;
revoke all on function private.write_segments(uuid, jsonb) from public;

-- The file name a recipient sees for a redacted copy: the original's name, marked as redacted, with
-- the extension of the redacted file's type.
create or replace function private.redacted_filename(p_original text, p_mime text)
returns text
language sql immutable set search_path = ''
as $$
  select regexp_replace(coalesce(nullif(p_original, ''), 'evidence'), '\.[A-Za-z0-9]{1,8}$', '') || '-redacted.'
    || case lower(p_mime) when 'video/mp4' then 'mp4' when 'audio/mp4' then 'm4a' when 'image/png' then 'png'
         when 'image/jpeg' then 'jpg' when 'application/pdf' then 'pdf' else 'bin' end;
$$;
revoke all on function private.redacted_filename(text, text) from public;

-- Grants and policies for the new tables ------------------------------------------------------------

alter table public.redactions enable row level security;
alter table public.derivatives enable row level security;
alter table public.media_info enable row level security;
alter table public.transcripts enable row level security;
alter table public.transcript_segments enable row level security;
alter table public.document_texts enable row level security;
revoke all on public.redactions, public.derivatives, public.media_info, public.transcripts,
  public.transcript_segments, public.document_texts from anon, authenticated;
revoke all on sequence public.transcript_segments_id_seq, public.document_texts_id_seq from anon, authenticated;

grant select on public.redactions, public.media_info, public.transcripts to authenticated;
grant select (id, org_id, evidence_id, kind, redaction_id, sha256, size_bytes, mime_type, source_sha256, details, created_at, disposed_at)
  on public.derivatives to authenticated;
grant select (id, transcript_id, org_id, evidence_id, idx, language, start_ms, end_ms, speaker, text, confidence, words)
  on public.transcript_segments to authenticated;
grant select (id, org_id, evidence_id, page, method, text) on public.document_texts to authenticated;

create policy "people with access see redactions" on public.redactions
for select to authenticated using ( (select private.can_access_evidence(evidence_id)) );
create policy "people with access see derived files" on public.derivatives
for select to authenticated using ( (select private.can_access_evidence(evidence_id)) );
create policy "people with access see media details" on public.media_info
for select to authenticated using ( (select private.can_access_evidence(evidence_id)) );
create policy "people with access see transcripts" on public.transcripts
for select to authenticated using ( (select private.can_access_evidence(evidence_id)) );
create policy "people with access read transcript text" on public.transcript_segments
for select to authenticated using ( (select private.can_access_evidence(evidence_id)) );
create policy "people with access read document text" on public.document_texts
for select to authenticated using ( (select private.can_access_evidence(evidence_id)) );

create trigger redactions_touch before update on public.redactions
for each row execute function private.touch_updated_at();
create trigger audit_redactions after insert or update or delete on public.redactions
for each row execute function private.write_audit();
create trigger audit_derivatives after insert or update or delete on public.derivatives
for each row execute function private.write_audit();
create trigger audit_transcripts after insert or update or delete on public.transcripts
for each row execute function private.write_audit();

-- Member functions ------------------------------------------------------------------------------------

-- Opens an item in the viewer: records one VIEW in its chain of custody and returns where the
-- original and its newest playback copy and thumbnail are stored, for short-lived links.
create or replace function public.open_in_viewer(p_evidence uuid)
returns table (role text, derivative_id uuid, storage_bucket text, storage_key text, storage_version_id text, sha256 text, mime_type text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null or not (select private.can_access_evidence(p_evidence)) then
    raise exception 'you cannot open this evidence' using errcode = 'insufficient_privilege';
  end if;
  if v_item.status <> 'verified' then
    raise exception 'this file has not passed its integrity check (status: %)', v_item.status using errcode = 'check_violation';
  end if;
  perform private.member_custody(p_evidence, 'VIEW', 'Opened in the viewer');
  return query
  select 'original'::text, null::uuid, v_item.storage_bucket, v_item.storage_path, v_item.storage_version_id, v_item.verified_sha256, v_item.mime_type
  union all
  select * from (
    select distinct on (d.kind) d.kind, d.id, d.storage_bucket, d.storage_key, null::text, d.sha256, d.mime_type
    from public.derivatives d
    where d.evidence_id = p_evidence and d.kind in ('proxy', 'thumbnail') and d.disposed_at is null
      and d.source_sha256 = v_item.verified_sha256
    order by d.kind, d.created_at desc
  ) latest;
end;
$$;

-- Opens or downloads a redacted copy. Recorded in the original's chain of custody first.
create or replace function public.record_derivative_access(p_derivative uuid, p_action public.custody_action, p_reason text default null)
returns table (storage_bucket text, storage_key text, sha256 text, mime_type text, filename text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_d public.derivatives;
  v_item public.evidence_items;
begin
  if p_action not in ('VIEW', 'DOWNLOAD') then
    raise exception 'access must be VIEW or DOWNLOAD' using errcode = 'check_violation';
  end if;
  select * into v_d from public.derivatives d where d.id = p_derivative;
  if v_d.id is null or not (select private.can_access_evidence(v_d.evidence_id)) then
    raise exception 'you cannot open this file' using errcode = 'insufficient_privilege';
  end if;
  if v_d.kind <> 'redacted' then
    raise exception 'playback copies and thumbnails open through the viewer' using errcode = 'check_violation';
  end if;
  select * into v_item from public.evidence_items e where e.id = v_d.evidence_id;
  if v_d.disposed_at is not null or v_item.status <> 'verified' then
    raise exception 'this redacted copy is no longer available' using errcode = 'check_violation';
  end if;
  if p_action = 'DOWNLOAD' and length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'a download needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;
  perform private.member_custody(v_d.evidence_id, p_action,
    case p_action when 'VIEW' then 'Viewed redacted copy ' || v_d.id
      else 'Downloaded redacted copy ' || v_d.id || ': ' || trim(p_reason) end);
  return query select v_d.storage_bucket, v_d.storage_key, v_d.sha256, v_d.mime_type, private.redacted_filename(v_item.original_filename, v_d.mime_type);
end;
$$;

-- Work in progress and its outcome for an item (the job queue itself is not readable).
create or replace function public.media_jobs_for(p_evidence uuid)
returns table (job_id uuid, kind text, status text, attempts int, last_error text, redaction_id uuid, language text,
  requested_by uuid, created_at timestamptz, finished_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (select private.can_access_evidence(p_evidence)) then
    raise exception 'you cannot see this evidence' using errcode = 'insufficient_privilege';
  end if;
  return query
  select j.id, j.kind, j.status, j.attempts, left(j.last_error, 500), j.redaction_id, j.params ->> 'language', j.requested_by, j.created_at, j.finished_at
  from private.media_jobs j where j.evidence_id = p_evidence order by j.created_at desc limit 100;
end;
$$;

-- Asks for a machine transcript. language: en, fr, or auto (detected; must turn out English or French).
create or replace function public.request_transcription(p_evidence uuid, p_language text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
  v_id uuid;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null or not (select private.can_access_evidence(p_evidence))
     or not (select private.is_staff(v_item.org_id, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot ask for a transcript of this item' using errcode = 'insufficient_privilege';
  end if;
  if v_item.kind not in ('video', 'audio') then
    raise exception 'only video and audio can be transcribed' using errcode = 'check_violation';
  end if;
  if p_language is null or p_language not in ('en', 'fr', 'auto') then
    raise exception 'language must be en, fr or auto' using errcode = 'check_violation';
  end if;
  v_item := private.live_item(p_evidence);
  if exists (select 1 from private.media_jobs j where j.evidence_id = p_evidence and j.kind = 'transcribe' and j.status in ('queued', 'running')) then
    raise exception 'a transcript of this item is already being made' using errcode = 'check_violation';
  end if;
  insert into private.media_jobs (evidence_id, org_id, kind, params, requested_by)
  values (p_evidence, v_item.org_id, 'transcribe', jsonb_build_object('language', p_language), (select auth.uid()))
  returning id into v_id;
  perform pg_notify('media_jobs', p_evidence::text);
  return v_id;
end;
$$;

-- Queues the automatic work again after it failed (for example a playback copy that could not be made).
create or replace function public.retry_media_processing(p_evidence uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null or not (select private.can_access_evidence(p_evidence))
     or not (select private.is_staff(v_item.org_id, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot reprocess this item' using errcode = 'insufficient_privilege';
  end if;
  perform private.live_item(p_evidence);
  perform private.queue_automatic_media_jobs(p_evidence);
end;
$$;

-- A person's correction of the current transcript, saved as a new version.
create or replace function public.save_transcript_edit(p_base uuid, p_segments jsonb, p_note text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_base public.transcripts;
  v_item public.evidence_items;
  v_problem text;
  v_id uuid;
  v_version int;
  v_count int;
  v_sha text;
begin
  select * into v_base from public.transcripts t where t.id = p_base;
  if v_base.id is null or not (select private.can_access_evidence(v_base.evidence_id))
     or not (select private.is_staff(v_base.org_id, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot edit this transcript' using errcode = 'insufficient_privilege';
  end if;
  v_item := private.live_item(v_base.evidence_id);
  -- Lock the current version so two people saving at once cannot both build on it.
  perform 1 from public.transcripts t where t.id = p_base for update;
  if (select t.superseded_at from public.transcripts t where t.id = p_base) is not null then
    raise exception 'someone saved a newer version of this transcript; reload it and make your change again' using errcode = 'serialization_failure';
  end if;
  if length(coalesce(trim(p_note), '')) < 5 then
    raise exception 'say what you changed and why (at least 5 characters)' using errcode = 'check_violation';
  end if;
  v_problem := private.transcript_segments_problem(p_segments);
  if v_problem is not null then
    raise exception 'the transcript cannot be saved: %', v_problem using errcode = 'check_violation';
  end if;
  select coalesce(max(t.version), 0) + 1 into v_version from public.transcripts t where t.evidence_id = v_base.evidence_id;
  update public.transcripts set superseded_at = now() where id = p_base;
  insert into public.transcripts (org_id, evidence_id, version, language, source, based_on, created_by, note)
  values (v_base.org_id, v_base.evidence_id, v_version, v_base.language, 'human', p_base, (select auth.uid()), trim(p_note))
  returning id into v_id;
  select w.segment_count, w.text_sha256 into v_count, v_sha from private.write_segments(v_id, p_segments) w;
  update public.transcripts set segment_count = v_count, text_sha256 = v_sha where id = v_id;
  perform private.member_custody(v_base.evidence_id, 'TRANSCRIPT_EDITED',
    'Transcript version ' || v_version || ' saved by a person from version ' || v_base.version || ': ' || v_count
      || ' segments, text sha256 ' || v_sha || '. Reason: ' || trim(p_note));
  return v_id;
end;
$$;

-- Creates or updates a draft redaction. Only drafts and failed renders can be changed; a rendered
-- redaction is part of the record and is replaced by making a new one.
create or replace function public.save_redaction(p_evidence uuid, p_redaction uuid, p_title text, p_purpose text, p_spec jsonb)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_item public.evidence_items;
  v_existing public.redactions;
  v_problem text;
  v_id uuid;
begin
  select * into v_item from public.evidence_items e where e.id = p_evidence;
  if v_item.id is null or not (select private.can_access_evidence(p_evidence))
     or not (select private.is_staff(v_item.org_id, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot redact this item' using errcode = 'insufficient_privilege';
  end if;
  v_item := private.live_item(p_evidence);
  if length(coalesce(trim(p_title), '')) < 1 or length(trim(p_title)) > 200 then
    raise exception 'give the redaction a title (up to 200 characters)' using errcode = 'check_violation';
  end if;
  if length(coalesce(trim(p_purpose), '')) < 5 then
    raise exception 'state the purpose of the redaction (at least 5 characters)' using errcode = 'check_violation';
  end if;
  v_problem := private.redaction_spec_problem(p_spec, v_item.kind, v_item.mime_type);
  if v_problem is not null then
    raise exception 'the redaction cannot be saved: %', v_problem using errcode = 'check_violation';
  end if;
  if p_redaction is null then
    insert into public.redactions (org_id, evidence_id, title, purpose, spec, created_by, updated_by)
    values (v_item.org_id, p_evidence, trim(p_title), trim(p_purpose), p_spec, (select auth.uid()), (select auth.uid()))
    returning id into v_id;
    return v_id;
  end if;
  select * into v_existing from public.redactions r where r.id = p_redaction for update;
  if v_existing.id is null or v_existing.evidence_id <> p_evidence then
    raise exception 'that redaction does not belong to this item' using errcode = 'check_violation';
  end if;
  if v_existing.status not in ('draft', 'failed') then
    raise exception 'this redaction is % and can no longer be changed; make a new one', v_existing.status using errcode = 'check_violation';
  end if;
  update public.redactions
    set title = trim(p_title), purpose = trim(p_purpose), spec = p_spec, status = 'draft', last_error = null, updated_by = (select auth.uid())
    where id = p_redaction;
  return p_redaction;
end;
$$;

-- Asks the worker to render a draft. The specification is frozen from this moment.
create or replace function public.render_redaction(p_redaction uuid)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_r public.redactions;
  v_item public.evidence_items;
  v_problem text;
  v_job uuid;
begin
  select * into v_r from public.redactions r where r.id = p_redaction for update;
  if v_r.id is null or not (select private.can_access_evidence(v_r.evidence_id))
     or not (select private.is_staff(v_r.org_id, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot render this redaction' using errcode = 'insufficient_privilege';
  end if;
  if v_r.status not in ('draft', 'failed') then
    raise exception 'this redaction is already %', v_r.status using errcode = 'check_violation';
  end if;
  v_item := private.live_item(v_r.evidence_id);
  v_problem := private.redaction_spec_problem(v_r.spec, v_item.kind, v_item.mime_type);
  if v_problem is not null then
    raise exception 'the redaction cannot be rendered: %', v_problem using errcode = 'check_violation';
  end if;
  update public.redactions set status = 'queued', last_error = null, updated_by = (select auth.uid()) where id = p_redaction;
  insert into private.media_jobs (evidence_id, org_id, kind, redaction_id, requested_by)
  values (v_r.evidence_id, v_r.org_id, 'redact', p_redaction, (select auth.uid()))
  returning id into v_job;
  perform pg_notify('media_jobs', v_r.evidence_id::text);
  return v_job;
end;
$$;

create or replace function public.discard_redaction(p_redaction uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_r public.redactions;
begin
  select * into v_r from public.redactions r where r.id = p_redaction for update;
  if v_r.id is null or not (select private.can_access_evidence(v_r.evidence_id))
     or not (select private.is_staff(v_r.org_id, array['investigator', 'admin']::public.member_role[])) then
    raise exception 'you cannot discard this redaction' using errcode = 'insufficient_privilege';
  end if;
  if v_r.status not in ('draft', 'failed') then
    raise exception 'only a draft or a failed redaction can be discarded (this one is %)', v_r.status using errcode = 'check_violation';
  end if;
  if length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'discarding needs a reason of at least 5 characters' using errcode = 'check_violation';
  end if;
  update public.redactions set status = 'discarded', discard_reason = trim(p_reason), updated_by = (select auth.uid()) where id = p_redaction;
end;
$$;

-- Search across transcripts (current version), document text, custody notes and item titles.
-- Snippets mark matches with [[ and ]]; the page escapes everything else.
create or replace function public.search_evidence(p_query text, p_case uuid default null, p_limit int default 50)
returns table (evidence_id uuid, case_id uuid, evidence_title text, source text, transcript_id uuid, start_ms int, end_ms int,
  page int, chain_index int, snippet text, rank real)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_q tsquery;
  v_limit int := greatest(1, least(coalesce(p_limit, 50), 200));
  v_opts text := 'StartSel=[[, StopSel=]], MaxWords=30, MinWords=12, MaxFragments=2, FragmentDelimiter=" … "';
begin
  if not (select private.mfa_verified()) then
    raise exception 'search needs two-step sign-in' using errcode = 'insufficient_privilege';
  end if;
  if length(coalesce(trim(p_query), '')) < 2 or length(p_query) > 500 then
    raise exception 'search for 2 to 500 characters' using errcode = 'check_violation';
  end if;
  v_q := private.search_query(p_query);
  if numnode(v_q) = 0 then return; end if;
  return query
  with hits as (
    select s.evidence_id, 'transcript'::text as source, s.transcript_id, s.start_ms, s.end_ms, null::int as page, null::int as chain_index,
      ts_headline(case s.language when 'fr' then 'private.french_unaccent' else 'private.english_unaccent' end::regconfig, s.text, v_q, v_opts) as snippet,
      ts_rank(s.tsv, v_q) as rank
    from public.transcript_segments s
    join public.transcripts t on t.id = s.transcript_id and t.superseded_at is null
    where s.tsv @@ v_q
    union all
    select d.evidence_id, 'document', null, null, null, d.page, null,
      ts_headline('private.simple_unaccent'::regconfig, d.text, v_q, v_opts), ts_rank(d.tsv, v_q)
    from public.document_texts d
    where d.tsv @@ v_q
    union all
    select c.evidence_id, 'note', null, null, null, null, c.chain_index,
      ts_headline('private.simple_unaccent'::regconfig, c.note, v_q, v_opts), ts_rank(private.search_tsv(c.note), v_q)
    from public.custody_events c
    where c.action = 'NOTE' and private.search_tsv(c.note) @@ v_q
    union all
    select e.id, 'item', null, null, null, null, null,
      ts_headline('private.simple_unaccent'::regconfig, concat_ws(' · ', e.title, e.original_filename), v_q, v_opts),
      ts_rank(private.search_tsv(concat_ws(' ', e.title, e.original_filename)), v_q)
    from public.evidence_items e
    where private.search_tsv(concat_ws(' ', e.title, e.original_filename)) @@ v_q
  )
  select h.evidence_id, e.case_id, e.title, h.source, h.transcript_id, h.start_ms, h.end_ms, h.page, h.chain_index, h.snippet, h.rank
  from hits h join public.evidence_items e on e.id = h.evidence_id
  where (p_case is null or e.case_id = p_case)
    and (select private.can_access_evidence(h.evidence_id))
  order by h.rank desc, e.created_at desc, h.start_ms nulls first, h.page nulls first
  limit v_limit;
end;
$$;

-- Media worker functions (media_worker only) ----------------------------------------------------------

create or replace function worker.claim_media_job(p_kinds text[] default null, p_lease interval default '2 hours')
returns table (job_id uuid, claim uuid, kind text, params jsonb, attempts int, evidence_id uuid, org_id uuid, evidence_kind public.evidence_kind,
  mime_type text, original_filename text, size_bytes bigint, storage_bucket text, storage_key text, storage_version_id text,
  verified_sha256 text, redaction_id uuid, redaction_spec jsonb)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query
  with next_job as (
    select j.id from private.media_jobs j
    join public.evidence_items e on e.id = j.evidence_id and e.status = 'verified'
    where (j.status = 'queued' or (j.status = 'running' and j.locked_at < now() - p_lease))
      and (p_kinds is null or j.kind = any (p_kinds))
    order by case j.kind when 'proxy' then 0 when 'redact' then 1 when 'extract_text' then 2 else 3 end, j.created_at, j.id
    for update of j skip locked
    limit 1
  ), claimed as (
    update private.media_jobs j
    set status = 'running', locked_at = now(), attempts = j.attempts + 1, claim = gen_random_uuid()
    from next_job where j.id = next_job.id
    returning j.*
  )
  select c.id, c.claim, c.kind, c.params, c.attempts, e.id, e.org_id, e.kind, e.mime_type, e.original_filename, e.size_bytes,
    e.storage_bucket, e.storage_path, e.storage_version_id, e.verified_sha256, c.redaction_id, r.spec
  from claimed c join public.evidence_items e on e.id = c.evidence_id
  left join public.redactions r on r.id = c.redaction_id;
end;
$$;

-- The running job for a claim, locked. A claim that was taken over after its lease ran out is refused.
create or replace function private.claimed_job(p_job uuid, p_claim uuid)
returns private.media_jobs
language plpgsql security definer set search_path = ''
as $$
declare
  v_job private.media_jobs;
begin
  select * into v_job from private.media_jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.status <> 'running' or v_job.claim is distinct from p_claim then
    raise exception 'media job % is not running under this claim', p_job using errcode = 'check_violation';
  end if;
  return v_job;
end;
$$;
revoke all on function private.claimed_job(uuid, uuid) from public;

-- Derived objects live under derived/<org>/<evidence>/ in the item's own bucket.
create or replace function private.check_derived_key(p_item public.evidence_items, p_key text)
returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_key is null or p_key !~ ('^derived/' || p_item.org_id || '/' || p_item.id || '/[0-9a-f-]{36}\.[a-z0-9]{1,5}$') then
    raise exception 'derived files must be stored under derived/<org>/<evidence>/<id>.<ext>' using errcode = 'check_violation';
  end if;
end;
$$;
revoke all on function private.check_derived_key(public.evidence_items, text) from public;

create or replace function worker.record_media_info(p_job uuid, p_claim uuid, p_info jsonb, p_waveform jsonb default null)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
  v_item public.evidence_items := private.live_item(v_job.evidence_id);
begin
  insert into public.media_info (evidence_id, org_id, container, duration_seconds, width, height, frame_rate, video_codec, audio_codec,
    audio_channels, sample_rate, page_count, waveform, details, probed_at)
  values (v_item.id, v_item.org_id, left(p_info ->> 'container', 200), (p_info ->> 'duration_seconds')::numeric, (p_info ->> 'width')::int,
    (p_info ->> 'height')::int, (p_info ->> 'frame_rate')::numeric, left(p_info ->> 'video_codec', 100), left(p_info ->> 'audio_codec', 100),
    (p_info ->> 'audio_channels')::int, (p_info ->> 'sample_rate')::int, (p_info ->> 'page_count')::int, p_waveform, p_info -> 'details', now())
  on conflict (evidence_id) do update set
    container = coalesce(excluded.container, public.media_info.container),
    duration_seconds = coalesce(excluded.duration_seconds, public.media_info.duration_seconds),
    width = coalesce(excluded.width, public.media_info.width),
    height = coalesce(excluded.height, public.media_info.height),
    frame_rate = coalesce(excluded.frame_rate, public.media_info.frame_rate),
    video_codec = coalesce(excluded.video_codec, public.media_info.video_codec),
    audio_codec = coalesce(excluded.audio_codec, public.media_info.audio_codec),
    audio_channels = coalesce(excluded.audio_channels, public.media_info.audio_channels),
    sample_rate = coalesce(excluded.sample_rate, public.media_info.sample_rate),
    page_count = coalesce(excluded.page_count, public.media_info.page_count),
    waveform = coalesce(excluded.waveform, public.media_info.waveform),
    details = coalesce(excluded.details, public.media_info.details),
    probed_at = now();
end;
$$;

-- Records a playback copy or a thumbnail. p_source_sha256 is the hash the worker computed from the
-- bytes it read; it must equal the item's verified hash, so a copy can only come from the original.
create or replace function worker.record_derivative(p_job uuid, p_claim uuid, p_kind text, p_storage_key text, p_sha256 text,
  p_size bigint, p_mime text, p_source_sha256 text, p_details jsonb default null)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
  v_item public.evidence_items := private.live_item(v_job.evidence_id);
  v_id uuid;
begin
  if v_job.kind <> 'proxy' or p_kind not in ('proxy', 'thumbnail') then
    raise exception 'a % job cannot record a % file', v_job.kind, p_kind using errcode = 'check_violation';
  end if;
  if p_source_sha256 is distinct from v_item.verified_sha256 then
    raise exception 'the file was made from bytes that do not match the verified original' using errcode = 'check_violation';
  end if;
  perform private.check_derived_key(v_item, p_storage_key);
  v_id := substring(p_storage_key from '([0-9a-f-]{36})\.[a-z0-9]+$')::uuid;
  perform set_config('openpinna.system_actor', 'media-worker', true);
  insert into public.derivatives (id, org_id, evidence_id, kind, storage_bucket, storage_key, sha256, size_bytes, mime_type, source_sha256, details)
  values (v_id, v_item.org_id, v_item.id, p_kind, v_item.storage_bucket, p_storage_key, p_sha256, p_size, p_mime, p_source_sha256, p_details);
  perform private.system_custody('media-worker', v_item.id, 'DERIVATIVE_CREATED',
    case p_kind when 'proxy' then 'Browser playback copy ' else 'Thumbnail ' end || v_id || ' made from the original (sha256 '
      || p_source_sha256 || '): sha256 ' || p_sha256 || ', ' || p_size || ' bytes, ' || p_mime || '. The original is unchanged.');
  perform set_config('openpinna.system_actor', '', true);
  return v_id;
end;
$$;

-- Records the text of a document, one row per page, replacing any earlier extraction.
create or replace function worker.record_document_text(p_job uuid, p_claim uuid, p_pages jsonb, p_source_sha256 text)
returns int
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
  v_item public.evidence_items := private.live_item(v_job.evidence_id);
  v_count int;
  v_layer int;
  v_ocr int;
  v_sha text;
begin
  if v_job.kind <> 'extract_text' then
    raise exception 'a % job cannot record document text', v_job.kind using errcode = 'check_violation';
  end if;
  if p_source_sha256 is distinct from v_item.verified_sha256 then
    raise exception 'the text was read from bytes that do not match the verified original' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_pages) is distinct from 'array' or jsonb_array_length(p_pages) > 10000 then
    raise exception 'pages must be a list of at most 10000 pages' using errcode = 'check_violation';
  end if;
  delete from public.document_texts where evidence_id = v_item.id;
  insert into public.document_texts (org_id, evidence_id, page, method, text)
  select v_item.org_id, v_item.id, (p.value ->> 'page')::int, p.value ->> 'method', p.value ->> 'text'
  from jsonb_array_elements(p_pages) p;
  select count(*), count(*) filter (where method in ('text-layer', 'plain-text')), count(*) filter (where method = 'ocr'),
    encode(extensions.digest(coalesce(string_agg(page || ':' || text, E'\n' order by page), ''), 'sha256'), 'hex')
    into v_count, v_layer, v_ocr, v_sha
  from public.document_texts where evidence_id = v_item.id;
  perform private.system_custody('media-worker', v_item.id, 'TEXT_EXTRACTED',
    'Text read from ' || v_count || ' page(s) for search (' || v_layer || ' from the file''s own text, ' || v_ocr
      || ' by OCR), text sha256 ' || v_sha || '. The original is unchanged.');
  return v_count;
end;
$$;

-- Records a machine transcript as a new version.
create or replace function worker.record_transcript(p_job uuid, p_claim uuid, p_language text, p_engine text, p_model text,
  p_model_sha256 text, p_segments jsonb, p_source_sha256 text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
  v_item public.evidence_items := private.live_item(v_job.evidence_id);
  v_problem text;
  v_id uuid;
  v_version int;
  v_count int;
  v_sha text;
begin
  if v_job.kind <> 'transcribe' then
    raise exception 'a % job cannot record a transcript', v_job.kind using errcode = 'check_violation';
  end if;
  if p_source_sha256 is distinct from v_item.verified_sha256 then
    raise exception 'the audio was read from bytes that do not match the verified original' using errcode = 'check_violation';
  end if;
  if p_language not in ('en', 'fr') or (v_job.params ->> 'language' <> 'auto' and v_job.params ->> 'language' <> p_language) then
    raise exception 'the transcript language (%) is not the one asked for (%)', p_language, v_job.params ->> 'language' using errcode = 'check_violation';
  end if;
  if length(coalesce(p_engine, '')) = 0 or length(coalesce(p_model, '')) = 0 or coalesce(p_model_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'a machine transcript must name its engine, model and the model file''s sha256' using errcode = 'check_violation';
  end if;
  v_problem := private.transcript_segments_problem(p_segments);
  if v_problem is not null then
    raise exception 'the transcript cannot be saved: %', v_problem using errcode = 'check_violation';
  end if;
  perform set_config('openpinna.system_actor', 'media-worker', true);
  perform 1 from public.transcripts t where t.evidence_id = v_item.id and t.superseded_at is null for update;
  select coalesce(max(t.version), 0) + 1 into v_version from public.transcripts t where t.evidence_id = v_item.id;
  update public.transcripts set superseded_at = now() where evidence_id = v_item.id and superseded_at is null;
  insert into public.transcripts (org_id, evidence_id, version, language, source, engine, model, model_sha256, requested_by)
  values (v_item.org_id, v_item.id, v_version, p_language, 'machine', left(p_engine, 200), left(p_model, 200), p_model_sha256, v_job.requested_by)
  returning id into v_id;
  select w.segment_count, w.text_sha256 into v_count, v_sha from private.write_segments(v_id, p_segments) w;
  update public.transcripts set segment_count = v_count, text_sha256 = v_sha where id = v_id;
  perform private.system_custody('media-worker', v_item.id, 'TRANSCRIBED',
    'Machine transcript version ' || v_version || ' (' || case p_language when 'fr' then 'French' else 'English' end || ') made by '
      || left(p_engine, 200) || ' with model ' || left(p_model, 200) || ' (sha256 ' || p_model_sha256 || ')'
      || coalesce(', requested by ' || v_job.requested_by, '') || ': ' || v_count || ' segments, text sha256 ' || v_sha
      || '. Not yet reviewed by a person.');
  perform set_config('openpinna.system_actor', '', true);
  return v_id;
end;
$$;

-- Records a rendered redaction. The custody note has a fixed form that the manifest verifier checks:
-- "Redacted copy <derivative> rendered from redaction <redaction> (spec sha256 <s>): sha256 <h>,
--  <size> bytes, <mime>. The original is unchanged."
create or replace function worker.record_redaction(p_job uuid, p_claim uuid, p_storage_key text, p_sha256 text, p_size bigint,
  p_mime text, p_source_sha256 text, p_spec_sha256 text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
  v_item public.evidence_items := private.live_item(v_job.evidence_id);
  v_r public.redactions;
  v_id uuid;
begin
  if v_job.kind <> 'redact' then
    raise exception 'a % job cannot record a redacted copy', v_job.kind using errcode = 'check_violation';
  end if;
  select * into v_r from public.redactions r where r.id = v_job.redaction_id for update;
  if v_r.status not in ('queued', 'rendering') then
    raise exception 'redaction % is %, not waiting to be rendered', v_r.id, v_r.status using errcode = 'check_violation';
  end if;
  if p_source_sha256 is distinct from v_item.verified_sha256 then
    raise exception 'the redacted copy was made from bytes that do not match the verified original' using errcode = 'check_violation';
  end if;
  if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' or coalesce(p_spec_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'sha256 values must be 64 lowercase hex characters' using errcode = 'check_violation';
  end if;
  perform private.check_derived_key(v_item, p_storage_key);
  v_id := substring(p_storage_key from '([0-9a-f-]{36})\.[a-z0-9]+$')::uuid;
  perform set_config('openpinna.system_actor', 'media-worker', true);
  insert into public.derivatives (id, org_id, evidence_id, kind, redaction_id, storage_bucket, storage_key, sha256, size_bytes, mime_type, source_sha256)
  values (v_id, v_item.org_id, v_item.id, 'redacted', v_r.id, v_item.storage_bucket, p_storage_key, p_sha256, p_size, p_mime, p_source_sha256);
  update public.redactions set status = 'ready', derivative_id = v_id, spec_sha256 = p_spec_sha256, rendered_at = now(), last_error = null
  where id = v_r.id;
  perform private.system_custody('media-worker', v_item.id, 'REDACTION_CREATED',
    'Redacted copy ' || v_id || ' rendered from redaction ' || v_r.id || ' (spec sha256 ' || p_spec_sha256 || '): sha256 '
      || p_sha256 || ', ' || p_size || ' bytes, ' || p_mime || '. The original is unchanged.');
  perform set_config('openpinna.system_actor', '', true);
  return v_id;
end;
$$;

create or replace function worker.start_redaction(p_job uuid, p_claim uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
begin
  perform set_config('openpinna.system_actor', 'media-worker', true);
  update public.redactions set status = 'rendering' where id = v_job.redaction_id and status = 'queued';
  perform set_config('openpinna.system_actor', '', true);
end;
$$;

create or replace function worker.finish_media_job(p_job uuid, p_claim uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
begin
  update private.media_jobs set status = 'done', finished_at = now(), last_error = null where id = p_job;
end;
$$;

-- p_permanent: the input can never succeed (for example a file type the worker cannot read), so the
-- job fails at once instead of being retried.
create or replace function worker.fail_media_job(p_job uuid, p_claim uuid, p_error text, p_permanent boolean default false, p_max_attempts int default 3)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_job private.media_jobs := private.claimed_job(p_job, p_claim);
begin
  if not p_permanent and v_job.attempts < p_max_attempts then
    update private.media_jobs set status = 'queued', locked_at = null, claim = null, last_error = left(p_error, 2000) where id = p_job;
    return 'queued';
  end if;
  update private.media_jobs set status = 'failed', claim = null, last_error = left(p_error, 2000), finished_at = now() where id = p_job;
  if v_job.kind = 'redact' then
    perform set_config('openpinna.system_actor', 'media-worker', true);
    update public.redactions set status = 'failed', last_error = left(p_error, 2000) where id = v_job.redaction_id and status in ('queued', 'rendering');
    perform set_config('openpinna.system_actor', '', true);
  end if;
  return 'failed';
end;
$$;

-- Disclosure of redacted copies -------------------------------------------------------------------

alter table public.disclosure_items add column derivative_id uuid references public.derivatives(id) on delete restrict;
create index disclosure_items_derivative_idx on public.disclosure_items(derivative_id);
comment on column public.disclosure_items.derivative_id is 'Set when the recipient receives a redacted copy instead of the original.';

-- p_redactions: rendered redactions whose copies the recipient gets instead of the originals. Each
-- must be of an item in p_evidence, at most one per item.
create or replace function public.create_disclosure_package(
  p_case uuid, p_title text, p_recipient_name text, p_recipient_org text, p_recipient_email text,
  p_purpose text, p_expires_at timestamptz, p_evidence uuid[], p_redactions uuid[])
returns table (package_id uuid, token text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_case public.cases;
  v_token text := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  v_id uuid;
  v_item uuid;
  v_count int;
  v_d public.derivatives;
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
  if coalesce(cardinality(p_redactions), 0) > 0 then
    if (select count(distinct x) from unnest(p_redactions) x) <> (
         select count(*) from public.redactions r join public.derivatives d on d.id = r.derivative_id
         where r.id = any (p_redactions) and r.status = 'ready' and d.disposed_at is null and r.evidence_id = any (p_evidence)) then
      raise exception 'every redacted copy must be rendered and belong to an item in this disclosure' using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.redactions r where r.id = any (p_redactions) group by r.evidence_id having count(*) > 1) then
      raise exception 'choose at most one redacted copy per item' using errcode = 'check_violation';
    end if;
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
    select d.* into v_d from public.redactions r join public.derivatives d on d.id = r.derivative_id
    where r.id = any (coalesce(p_redactions, '{}'::uuid[])) and r.evidence_id = v_item;
    insert into public.disclosure_items (package_id, evidence_id, org_id, derivative_id) values (v_id, v_item, v_case.org_id, v_d.id);
    -- The custody note names the package, not the recipient, so a manifest given to one
    -- recipient does not reveal who else received the item. The package record holds the rest.
    perform private.member_custody(v_item, 'DISCLOSED',
      'Disclosed in package ' || v_id
        || case when v_d.id is not null then ' as redacted copy ' || v_d.id || ' (sha256 ' || v_d.sha256 || ')' else '' end
        || ', link expires ' || to_char(p_expires_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"'));
  end loop;
  return query select v_id, v_token;
end;
$$;

-- The original signature stays, for callers that disclose originals only.
create or replace function public.create_disclosure_package(
  p_case uuid, p_title text, p_recipient_name text, p_recipient_org text, p_recipient_email text,
  p_purpose text, p_expires_at timestamptz, p_evidence uuid[])
returns table (package_id uuid, token text)
language sql volatile security definer set search_path = ''
as $$
  select * from public.create_disclosure_package(p_case, p_title, p_recipient_name, p_recipient_org, p_recipient_email,
    p_purpose, p_expires_at, p_evidence, null::uuid[]);
$$;

-- What a recipient receives for one item: the original, or a redacted copy and the specification
-- behind it, for the manifest.
create or replace function private.disclosed_file(p_package uuid, p_evidence uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when d.id is null then jsonb_build_object('kind', 'original', 'sha256', e.verified_sha256)
    else jsonb_build_object(
      'kind', 'redacted',
      'derivative_id', d.id,
      'redaction_id', r.id,
      'sha256', d.sha256,
      'size_bytes', d.size_bytes,
      'mime_type', d.mime_type,
      'filename', private.redacted_filename(e.original_filename, d.mime_type),
      'source_sha256', d.source_sha256,
      'spec', r.spec,
      'spec_sha256', r.spec_sha256,
      'rendered_at', to_char(r.rendered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
    end
  from public.disclosure_items i
  join public.evidence_items e on e.id = i.evidence_id
  left join public.derivatives d on d.id = i.derivative_id
  left join public.redactions r on r.id = d.redaction_id
  where i.package_id = p_package and i.evidence_id = p_evidence;
$$;
revoke all on function private.disclosed_file(uuid, uuid) from public;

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
      'evidence_id', e.id, 'title', e.title,
      'original_filename', case when d.id is null then e.original_filename else private.redacted_filename(e.original_filename, d.mime_type) end,
      'mime_type', coalesce(d.mime_type, e.mime_type),
      'kind', e.kind,
      'size_bytes', coalesce(d.size_bytes, e.size_bytes),
      'sha256', coalesce(d.sha256, e.verified_sha256),
      'redacted', d.id is not null,
      'status', case when d.disposed_at is not null then 'disposed' else e.status::text end
    ) order by e.created_at, e.id), '[]'::jsonb)
    from public.disclosure_items i join public.evidence_items e on e.id = i.evidence_id
    left join public.derivatives d on d.id = i.derivative_id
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
  v_d public.derivatives;
begin
  if p_action not in ('VIEW', 'DOWNLOAD') then
    raise exception 'access must be VIEW or DOWNLOAD' using errcode = 'check_violation';
  end if;
  select e.* into v_item from public.disclosure_items i join public.evidence_items e on e.id = i.evidence_id
  where i.package_id = v_pkg.id and i.evidence_id = p_evidence;
  if v_item.id is null then
    raise exception 'that item is not part of this disclosure' using errcode = 'insufficient_privilege';
  end if;
  select d.* into v_d from public.disclosure_items i join public.derivatives d on d.id = i.derivative_id
  where i.package_id = v_pkg.id and i.evidence_id = p_evidence;
  if v_item.status <> 'verified' or v_d.disposed_at is not null then
    raise exception 'this item is no longer available (status: %)', case when v_d.disposed_at is not null then 'disposed' else v_item.status::text end
      using errcode = 'check_violation';
  end if;
  insert into public.disclosure_access_log (package_id, org_id, evidence_id, action, ip, user_agent)
  values (v_pkg.id, v_pkg.org_id, p_evidence, case p_action when 'VIEW' then 'viewed' else 'downloaded' end, p_ip, left(p_user_agent, 500));
  if v_d.id is not null then
    perform private.system_custody('disclosure-portal', p_evidence, 'DISCLOSURE_OPENED',
      case p_action when 'VIEW' then 'Viewed' else 'Downloaded' end || ' redacted copy ' || v_d.id || ' by the recipient of disclosure package ' || v_pkg.id);
    return query select v_d.storage_bucket, v_d.storage_key, null::text, v_d.sha256,
      private.redacted_filename(v_item.original_filename, v_d.mime_type), v_d.mime_type, v_pkg.recipient_name, v_pkg.id;
    return;
  end if;
  perform private.system_custody('disclosure-portal', p_evidence, 'DISCLOSURE_OPENED',
    case p_action when 'VIEW' then 'Viewed' else 'Downloaded' end || ' by the recipient of disclosure package ' || v_pkg.id);
  return query select v_item.storage_bucket, v_item.storage_path, v_item.storage_version_id, v_item.verified_sha256,
    v_item.original_filename, v_item.mime_type, v_pkg.recipient_name, v_pkg.id;
end;
$$;

-- Manifests, format 2: each item also lists its rendered redacted copies; a disclosure manifest also
-- says, per item, which file the recipient received.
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
      where ce.evidence_id = e.id),
    'redacted_copies', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'derivative_id', d.id,
        'redaction_id', r.id,
        'title', r.title,
        'sha256', d.sha256,
        'size_bytes', d.size_bytes,
        'mime_type', d.mime_type,
        'spec_sha256', r.spec_sha256,
        'rendered_at', to_char(r.rendered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'disposed', d.disposed_at is not null
      ) order by r.rendered_at, d.id), '[]'::jsonb)
      from public.redactions r join public.derivatives d on d.id = r.derivative_id
      where r.evidence_id = e.id and r.status = 'ready')
  ) order by e.created_at, e.id), '[]'::jsonb)
  from public.evidence_items e left join public.cases c on c.id = e.case_id
  where e.id = any (p_items);
$$;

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
    'format', 'openpinna-manifest/2',
    'generated_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'organization', (select o.name from public.organizations o where o.id = v_case.org_id),
    'case', jsonb_build_object('id', v_case.id, 'case_number', v_case.case_number, 'title', v_case.title),
    'disclosure', null,
    'items', private.manifest_items(v_items));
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
    'format', 'openpinna-manifest/2',
    'generated_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'organization', (select o.name from public.organizations o where o.id = v_pkg.org_id),
    'case', (select jsonb_build_object('id', c.id, 'case_number', c.case_number, 'title', c.title) from public.cases c where c.id = v_pkg.case_id),
    'disclosure', private.package_summary(v_pkg),
    'items', (
      select coalesce(jsonb_agg(it.value || jsonb_build_object('disclosed_file', private.disclosed_file(v_pkg.id, (it.value ->> 'evidence_id')::uuid))
        order by it.ord), '[]'::jsonb)
      from jsonb_array_elements(private.manifest_items(v_items)) with ordinality it(value, ord)));
end;
$$;

-- Disposal also removes derived files and text ---------------------------------------------------------

-- The derived files to delete for a disposal an admin started. Cancels the item's open media jobs and
-- locks the item, so a result being recorded right now is either finished first (and listed here) or
-- refused.
create or replace function worker.disposal_derivatives(p_request uuid)
returns table (derivative_id uuid, storage_bucket text, storage_key text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
begin
  select * into v_req from public.disposition_requests d where d.id = p_request for update;
  if v_req.id is null or v_req.status <> 'disposing' then
    raise exception 'disposal % has not been started by an admin', p_request using errcode = 'check_violation';
  end if;
  perform 1 from public.evidence_items e where e.id = v_req.evidence_id for update;
  update private.media_jobs set status = 'cancelled', claim = null, finished_at = now(), last_error = 'Cancelled: the item is being disposed of'
  where evidence_id = v_req.evidence_id and status in ('queued', 'running');
  perform set_config('openpinna.system_actor', 'storage-service', true);
  update public.redactions set status = 'failed', last_error = 'Cancelled: the item is being disposed of'
  where evidence_id = v_req.evidence_id and status in ('queued', 'rendering');
  perform set_config('openpinna.system_actor', '', true);
  return query select d.id, d.storage_bucket, d.storage_key from public.derivatives d
  where d.evidence_id = v_req.evidence_id and d.disposed_at is null order by d.created_at;
end;
$$;

-- Records derived files the storage confirmed deleted.
create or replace function worker.record_derivatives_deleted(p_request uuid, p_derivatives uuid[])
returns int
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
  v_ids text;
  v_count int;
begin
  select * into v_req from public.disposition_requests d where d.id = p_request for update;
  if v_req.id is null or v_req.status <> 'disposing' then
    raise exception 'disposal % is not in progress', p_request using errcode = 'check_violation';
  end if;
  perform set_config('openpinna.system_actor', 'storage-service', true);
  with done as (
    update public.derivatives set disposed_at = now()
    where evidence_id = v_req.evidence_id and id = any (coalesce(p_derivatives, '{}'::uuid[])) and disposed_at is null
    returning id
  )
  select count(*), string_agg(id::text, ', ' order by id) into v_count, v_ids from done;
  if v_count > 0 then
    perform private.system_custody('storage-service', v_req.evidence_id, 'NOTE',
      'Disposal ' || p_request || ' deleted ' || v_count || ' derived file(s): ' || v_ids);
  end if;
  perform set_config('openpinna.system_actor', '', true);
  return v_count;
end;
$$;

-- Same as before, plus: refuses while derived files remain, and deletes the item's transcript text
-- and search text (transcript versions and their hashes stay on record).
create or replace function worker.record_disposal(p_request uuid, p_error text default null)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_req public.disposition_requests;
  v_approvers text;
  v_segments int;
  v_pages int;
  v_derived int;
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
  if exists (select 1 from public.derivatives d where d.evidence_id = v_req.evidence_id and d.disposed_at is null) then
    raise exception 'derived files of this item must be deleted before the disposal is recorded' using errcode = 'check_violation';
  end if;
  update private.media_jobs set status = 'cancelled', claim = null, finished_at = now(), last_error = 'Cancelled: the item was disposed of'
  where evidence_id = v_req.evidence_id and status in ('queued', 'running');
  select string_agg(a.approver::text, ', ' order by a.created_at) into v_approvers
  from public.disposition_approvals a where a.request_id = p_request and a.approve;
  perform set_config('openpinna.system_actor', 'storage-service', true);
  update public.disposition_requests set status = 'disposed', disposed_at = now(), last_error = null where id = p_request;
  update public.evidence_items set status = 'disposed' where id = v_req.evidence_id;
  delete from public.transcript_segments where evidence_id = v_req.evidence_id;
  get diagnostics v_segments = row_count;
  update public.transcripts set text_deleted_at = now() where evidence_id = v_req.evidence_id and text_deleted_at is null;
  delete from public.document_texts where evidence_id = v_req.evidence_id;
  get diagnostics v_pages = row_count;
  select count(*) into v_derived from public.derivatives d where d.evidence_id = v_req.evidence_id;
  perform private.system_custody('storage-service', v_req.evidence_id, 'DISPOSED',
    'Stored file deleted under disposal request ' || p_request || ' (requested by ' || v_req.requested_by
      || ', approved by ' || v_approvers || ', carried out by ' || v_req.disposing_by || ')'
      || case when v_derived + v_segments + v_pages > 0
              then format('; also deleted: %s derived file(s), %s transcript segment(s), %s page(s) of search text', v_derived, v_segments, v_pages)
              else '' end);
  perform set_config('openpinna.system_actor', '', true);
  return 'disposed';
end;
$$;

-- Grants -----------------------------------------------------------------------------------------------

revoke all on function public.open_in_viewer(uuid) from public, anon;
revoke all on function public.record_derivative_access(uuid, public.custody_action, text) from public, anon;
revoke all on function public.media_jobs_for(uuid) from public, anon;
revoke all on function public.request_transcription(uuid, text) from public, anon;
revoke all on function public.retry_media_processing(uuid) from public, anon;
revoke all on function public.save_transcript_edit(uuid, jsonb, text) from public, anon;
revoke all on function public.save_redaction(uuid, uuid, text, text, jsonb) from public, anon;
revoke all on function public.render_redaction(uuid) from public, anon;
revoke all on function public.discard_redaction(uuid, text) from public, anon;
revoke all on function public.search_evidence(text, uuid, int) from public, anon;
revoke all on function public.create_disclosure_package(uuid, text, text, text, text, text, timestamptz, uuid[], uuid[]) from public, anon;
grant execute on function public.open_in_viewer(uuid) to authenticated;
grant execute on function public.record_derivative_access(uuid, public.custody_action, text) to authenticated;
grant execute on function public.media_jobs_for(uuid) to authenticated;
grant execute on function public.request_transcription(uuid, text) to authenticated;
grant execute on function public.retry_media_processing(uuid) to authenticated;
grant execute on function public.save_transcript_edit(uuid, jsonb, text) to authenticated;
grant execute on function public.save_redaction(uuid, uuid, text, text, jsonb) to authenticated;
grant execute on function public.render_redaction(uuid) to authenticated;
grant execute on function public.discard_redaction(uuid, text) to authenticated;
grant execute on function public.search_evidence(text, uuid, int) to authenticated;
grant execute on function public.create_disclosure_package(uuid, text, text, text, text, text, timestamptz, uuid[], uuid[]) to authenticated;

revoke all on function worker.claim_media_job(text[], interval) from public, anon, authenticated;
revoke all on function worker.record_media_info(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke all on function worker.record_derivative(uuid, uuid, text, text, text, bigint, text, text, jsonb) from public, anon, authenticated;
revoke all on function worker.record_document_text(uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function worker.record_transcript(uuid, uuid, text, text, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function worker.record_redaction(uuid, uuid, text, text, bigint, text, text, text) from public, anon, authenticated;
revoke all on function worker.start_redaction(uuid, uuid) from public, anon, authenticated;
revoke all on function worker.finish_media_job(uuid, uuid) from public, anon, authenticated;
revoke all on function worker.fail_media_job(uuid, uuid, text, boolean, int) from public, anon, authenticated;
revoke all on function worker.disposal_derivatives(uuid) from public, anon, authenticated;
revoke all on function worker.record_derivatives_deleted(uuid, uuid[]) from public, anon, authenticated;
grant execute on function worker.claim_media_job(text[], interval) to media_worker, service_role;
grant execute on function worker.record_media_info(uuid, uuid, jsonb, jsonb) to media_worker, service_role;
grant execute on function worker.record_derivative(uuid, uuid, text, text, text, bigint, text, text, jsonb) to media_worker, service_role;
grant execute on function worker.record_document_text(uuid, uuid, jsonb, text) to media_worker, service_role;
grant execute on function worker.record_transcript(uuid, uuid, text, text, text, text, jsonb, text) to media_worker, service_role;
grant execute on function worker.record_redaction(uuid, uuid, text, text, bigint, text, text, text) to media_worker, service_role;
grant execute on function worker.start_redaction(uuid, uuid) to media_worker, service_role;
grant execute on function worker.finish_media_job(uuid, uuid) to media_worker, service_role;
grant execute on function worker.fail_media_job(uuid, uuid, text, boolean, int) to media_worker, service_role;
grant execute on function worker.disposal_derivatives(uuid) to evidence_service, service_role;
grant execute on function worker.record_derivatives_deleted(uuid, uuid[]) to evidence_service, service_role;

-- Already-verified items get their automatic jobs once ------------------------------------------------

select private.queue_automatic_media_jobs(e.id) from public.evidence_items e where e.status = 'verified';
