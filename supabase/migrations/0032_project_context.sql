-- Project context: what the AI works from in a project. A set of spec files in Markdown that people and the AI write
-- ('spec'), and the sources behind them: uploaded files ('file') and web links ('link'). Notes (0017) stay separate.
--
--   * project_context_files is the list: name, one-line summary, version. Members READ it through RLS and get live changes.
--   * project_context_versions holds the text: every saved version of a spec, and the text the server read out of an
--     uploaded file. Clients get no access; the server checks membership first.
--   * An uploaded file itself is an object in Cloudflare R2, under context/<project>/<file>.
--   * Only the server writes, through the app_context_* functions below (service role only). Any member adds, edits, renames
--     and deletes. A deleted file is kept for 30 days (deleted_at); then its rows go and the server removes its object.
--   * A save names the version it was made from; a file that changed since is not overwritten ('stale').
--
-- Only adds tables and functions, so it can run before the server that uses it is deployed.

create table public.project_context_files (
  id uuid primary key,
  project_id uuid not null references public.projects (id) on delete cascade,
  kind text not null check (kind in ('spec', 'file', 'link')),
  name text not null check (char_length(name) between 1 and 120 and name !~ '[[:cntrl:]]'),
  summary text not null default '' check (char_length(summary) <= 200 and summary !~ '[[:cntrl:]]'),
  version integer not null default 1 check (version >= 1),
  -- links only
  url text check (url is null or (char_length(url) <= 2000 and url ~ '^https://')),
  -- uploads only: the size, and whether the server could read text out of it
  bytes bigint check (bytes is null or bytes between 0 and 26214400),
  readable boolean not null default true,
  object_key text check (object_key is null or char_length(object_key) <= 200),
  created_by uuid references public.profiles (id) on delete set null,
  updated_by uuid references public.profiles (id) on delete set null,
  -- the last change was written by the AI, for the person in updated_by
  by_ai boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check ((kind = 'link') = (url is not null)),
  check ((kind = 'file') = (object_key is not null))
);

-- One live file per name in a project, whatever its case; a deleted one frees its name.
create unique index project_context_files_name_idx on public.project_context_files (project_id, lower(name)) where deleted_at is null;
create index project_context_files_project_idx on public.project_context_files (project_id, updated_at desc);

create table public.project_context_versions (
  file_id uuid not null references public.project_context_files (id) on delete cascade,
  version integer not null check (version >= 1),
  body text not null default '' check (char_length(body) <= 400000),
  created_by uuid references public.profiles (id) on delete set null,
  by_ai boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (file_id, version)
);

alter table public.project_context_files enable row level security;
alter table public.project_context_versions enable row level security;
-- Members also see the row of a deleted file (its name, never its text): a change they may not read is not sent to them, so
-- open apps would keep showing the file. The app leaves deleted rows out of its list.
create policy project_context_files_select on public.project_context_files for select to authenticated
  using (public.is_project_member(project_id));
revoke all on public.project_context_files, public.project_context_versions from anon, authenticated;
grant select on public.project_context_files to authenticated;

alter publication supabase_realtime add table public.project_context_files;

-- ================================================================== server-only functions (service role)

-- Adds a spec, an uploaded file or a link. p_body is the spec's text, or the text read out of an uploaded file.
create function public.app_context_add(
  p_user uuid, p_project uuid, p_id uuid, p_kind text, p_name text, p_summary text, p_body text,
  p_url text default null, p_bytes bigint default null, p_readable boolean default true, p_key text default null, p_ai boolean default false
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := trim(coalesce(p_name, ''));
begin
  if public.project_role_of(p_user, p_project) is null then raise exception 'not_found'; end if;
  if char_length(v_name) not between 1 and 120 or v_name ~ '[[:cntrl:]]' then raise exception 'invalid_name'; end if;
  if p_kind = 'spec' and (v_name !~ '\.md$' or char_length(coalesce(p_body, '')) > 40000) then raise exception 'invalid_scope'; end if;
  -- an object lives under its own project and file, and nowhere else
  if p_kind = 'file' and p_key is distinct from ('context/' || p_project::text || '/' || p_id::text) then raise exception 'invalid_scope'; end if;
  -- one add at a time per project, so the count below cannot be passed by two at once
  perform 1 from public.projects where id = p_project for update;
  if (select count(*) from public.project_context_files where project_id = p_project and deleted_at is null) >= 300 then raise exception 'context_full'; end if;
  insert into public.project_context_files (id, project_id, kind, name, summary, url, bytes, readable, object_key, created_by, updated_by, by_ai)
  values (p_id, p_project, p_kind, v_name, coalesce(p_summary, ''), p_url, p_bytes, coalesce(p_readable, true), p_key, p_user, p_user, coalesce(p_ai, false));
  insert into public.project_context_versions (file_id, version, body, created_by, by_ai)
  values (p_id, 1, coalesce(p_body, ''), p_user, coalesce(p_ai, false));
exception
  when unique_violation then raise exception 'context_exists';
  when check_violation then raise exception 'invalid_scope';
end;
$$;

-- Saves a spec. Only specs have text people and the AI change. The last 100 versions are kept.
create function public.app_context_save(p_user uuid, p_file uuid, p_base integer, p_body text, p_summary text, p_ai boolean default false) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
  v_kind text;
  v_version integer;
begin
  select project_id, kind, version into v_project, v_kind, v_version from public.project_context_files where id = p_file and deleted_at is null for update;
  if v_project is null or public.project_role_of(p_user, v_project) is null then raise exception 'not_found'; end if;
  if v_kind <> 'spec' or char_length(coalesce(p_body, '')) > 40000 then raise exception 'invalid_scope'; end if;
  if p_base is distinct from v_version then raise exception 'context_stale'; end if;
  v_version := v_version + 1;
  update public.project_context_files
     set version = v_version, summary = coalesce(p_summary, ''), updated_by = p_user, by_ai = coalesce(p_ai, false), updated_at = now()
   where id = p_file;
  insert into public.project_context_versions (file_id, version, body, created_by, by_ai) values (p_file, v_version, coalesce(p_body, ''), p_user, coalesce(p_ai, false));
  delete from public.project_context_versions where file_id = p_file and version <= v_version - 100;
  return v_version;
exception
  when check_violation then raise exception 'invalid_scope';
end;
$$;

create function public.app_context_rename(p_user uuid, p_file uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
  v_kind text;
  v_name text := trim(coalesce(p_name, ''));
begin
  select project_id, kind into v_project, v_kind from public.project_context_files where id = p_file and deleted_at is null for update;
  if v_project is null or public.project_role_of(p_user, v_project) is null then raise exception 'not_found'; end if;
  if char_length(v_name) not between 1 and 120 or v_name ~ '[[:cntrl:]]' or (v_kind = 'spec' and v_name !~ '\.md$') then raise exception 'invalid_name'; end if;
  update public.project_context_files set name = v_name, updated_by = p_user, by_ai = false, updated_at = now() where id = p_file;
exception
  when unique_violation then raise exception 'context_exists';
end;
$$;

-- Any member. Returns the objects of files deleted more than 30 days ago that are now gone for good, so the server
-- removes them.
create function public.app_context_delete(p_user uuid, p_file uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
  v_purged text[];
begin
  select project_id into v_project from public.project_context_files where id = p_file and deleted_at is null for update;
  if v_project is null or public.project_role_of(p_user, v_project) is null then raise exception 'not_found'; end if;
  update public.project_context_files set deleted_at = now(), updated_by = p_user, by_ai = false where id = p_file;
  with gone as (
    delete from public.project_context_files where project_id = v_project and deleted_at < now() - interval '30 days' returning object_key
  )
  select coalesce(array_agg(object_key) filter (where object_key is not null), '{}') into v_purged from gone;
  return jsonb_build_object('purged', to_jsonb(v_purged));
end;
$$;

revoke execute on function public.app_context_add(uuid, uuid, uuid, text, text, text, text, text, bigint, boolean, text, boolean) from public, anon, authenticated;
revoke execute on function public.app_context_save(uuid, uuid, integer, text, text, boolean) from public, anon, authenticated;
revoke execute on function public.app_context_rename(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.app_context_delete(uuid, uuid) from public, anon, authenticated;
grant execute on function public.app_context_add(uuid, uuid, uuid, text, text, text, text, text, bigint, boolean, text, boolean) to service_role;
grant execute on function public.app_context_save(uuid, uuid, integer, text, text, boolean) to service_role;
grant execute on function public.app_context_rename(uuid, uuid, text) to service_role;
grant execute on function public.app_context_delete(uuid, uuid) to service_role;
