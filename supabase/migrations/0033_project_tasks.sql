-- Tasks: one piece of work in a project, with its own brief and its own "done when". Context (0032) belongs to the project and
-- lasts; a task starts and ends. The AI writes the brief in a chat, a person starts it, and only then may the AI make a new design.
--
--   * One task runs in a chat at a time. A new brief replaces one that was not started; starting it closes the one that ran.
--   * state: draft (waits for Start), active, done (every "done when" checked), closed (ended by a person or by the next task),
--     dropped (a draft replaced by a newer one).
--   * brief (jsonb, written by the server): scope, out, done [{t, ok, note}], rules [{f, t}], guesses, notes.
--   * People who can open the chat READ its tasks through RLS and get live changes. Only the server writes, through app_task_*.
--
-- Only adds a table and functions, so it can run before the server that uses it is deployed.

create table public.project_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  chat_id uuid not null references public.chats (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80 and title !~ '[[:cntrl:]]'),
  brief jsonb not null check (jsonb_typeof(brief) = 'object' and coalesce(jsonb_typeof(brief -> 'done') = 'array', false) and octet_length(brief::text) <= 40000),
  make_in text not null check (make_in in ('canvas', 'code')),
  state text not null default 'draft' check (state in ('draft', 'active', 'done', 'closed', 'dropped')),
  -- the person the AI was answering when it wrote the brief, and the person who pressed Start
  created_by uuid references public.profiles (id) on delete set null,
  started_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  updated_at timestamptz not null default now()
);

create unique index project_tasks_active_idx on public.project_tasks (chat_id) where state = 'active';
create unique index project_tasks_draft_idx on public.project_tasks (chat_id) where state = 'draft';
create index project_tasks_chat_idx on public.project_tasks (chat_id, created_at desc);
create index project_tasks_project_idx on public.project_tasks (project_id, updated_at desc);

alter table public.project_tasks enable row level security;
create policy project_tasks_select on public.project_tasks for select to authenticated using (public.is_chat_member(chat_id));
revoke all on public.project_tasks from anon, authenticated;
grant select on public.project_tasks to authenticated;

alter publication supabase_realtime add table public.project_tasks;

-- ================================================================== server-only functions (service role)

-- The AI's brief. It waits for a person to start it.
create function public.app_task_propose(p_user uuid, p_chat uuid, p_title text, p_brief jsonb, p_make text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
  v_id uuid;
begin
  -- the chat row is the lock for everything about its tasks
  select project_id into v_project from public.chats where id = p_chat for update;
  if v_project is null or not public.user_can_access_chat(p_user, p_chat) then raise exception 'not_found'; end if;
  update public.project_tasks set state = 'dropped', updated_at = now() where chat_id = p_chat and state = 'draft';
  insert into public.project_tasks (project_id, chat_id, title, brief, make_in, created_by)
  values (v_project, p_chat, trim(coalesce(p_title, '')), p_brief, p_make, p_user)
  returning id into v_id;
  return v_id;
exception
  when check_violation or not_null_violation then raise exception 'invalid_scope';
end;
$$;

-- A person presses Start. The server passes the signed-in person; the AI has no way to call this.
create function public.app_task_start(p_user uuid, p_task uuid, p_make text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_chat uuid;
  v_state text;
begin
  select chat_id into v_chat from public.project_tasks where id = p_task;
  perform 1 from public.chats where id = v_chat for update;
  select state into v_state from public.project_tasks where id = p_task for update;
  if v_state is null or not public.user_can_access_chat(p_user, v_chat) then raise exception 'not_found'; end if;
  if v_state <> 'draft' then raise exception 'task_not_waiting'; end if;
  if p_make is null or p_make not in ('canvas', 'code') then raise exception 'invalid_scope'; end if;
  update public.project_tasks set state = 'closed', updated_at = now() where chat_id = v_chat and state = 'active';
  update public.project_tasks set state = 'active', make_in = p_make, started_by = p_user, started_at = now(), updated_at = now() where id = p_task;
end;
$$;

-- A person ends a task that waits or runs.
create function public.app_task_close(p_user uuid, p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_chat uuid;
begin
  select chat_id into v_chat from public.project_tasks where id = p_task;
  perform 1 from public.chats where id = v_chat for update;
  if v_chat is null or not public.user_can_access_chat(p_user, v_chat) then raise exception 'not_found'; end if;
  update public.project_tasks set state = 'closed', updated_at = now() where id = p_task and state in ('draft', 'active');
  if not found then raise exception 'task_not_waiting'; end if;
end;
$$;

-- What the AI found when it checked its work: one {ok, note} for each "done when", in order. The words of the list stay as the
-- person agreed to them. The task is done when every one is ok.
create function public.app_task_check(p_user uuid, p_task uuid, p_results jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.project_tasks;
  v_done jsonb;
  v_state text;
begin
  select * into v from public.project_tasks where id = p_task for update;
  if v.id is null or not public.user_can_access_chat(p_user, v.chat_id) then raise exception 'not_found'; end if;
  if v.state <> 'active' then raise exception 'task_not_active'; end if;
  if jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results) <> jsonb_array_length(v.brief -> 'done') then raise exception 'invalid_scope'; end if;
  select jsonb_agg(jsonb_build_object('t', d.item ->> 't', 'ok', coalesce((r.item ->> 'ok')::boolean, false), 'note', left(coalesce(r.item ->> 'note', ''), 300)) order by d.n)
    into v_done
    from jsonb_array_elements(v.brief -> 'done') with ordinality as d(item, n)
    join jsonb_array_elements(p_results) with ordinality as r(item, n) on r.n = d.n;
  v_state := case when (select bool_and((x ->> 'ok')::boolean) from jsonb_array_elements(v_done) x) then 'done' else 'active' end;
  update public.project_tasks set brief = jsonb_set(brief, '{done}', v_done), state = v_state, updated_at = now() where id = p_task;
  return v_state;
exception
  when check_violation then raise exception 'invalid_scope';
end;
$$;

-- A detail that belongs to this task and not to the project's Context. The last 20 are kept.
create function public.app_task_note(p_user uuid, p_task uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.project_tasks;
  v_notes jsonb;
begin
  select * into v from public.project_tasks where id = p_task for update;
  if v.id is null or not public.user_can_access_chat(p_user, v.chat_id) then raise exception 'not_found'; end if;
  if v.state not in ('draft', 'active', 'done') then raise exception 'task_not_active'; end if;
  if char_length(trim(coalesce(p_note, ''))) not between 1 and 300 then raise exception 'invalid_scope'; end if;
  v_notes := coalesce(v.brief -> 'notes', '[]'::jsonb) || to_jsonb(trim(p_note));
  while jsonb_array_length(v_notes) > 20 loop v_notes := v_notes - 0; end loop;
  update public.project_tasks set brief = jsonb_set(brief, '{notes}', v_notes), updated_at = now() where id = p_task;
exception
  when check_violation then raise exception 'invalid_scope';
end;
$$;

revoke execute on function public.app_task_propose(uuid, uuid, text, jsonb, text) from public, anon, authenticated;
revoke execute on function public.app_task_start(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.app_task_close(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.app_task_check(uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.app_task_note(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.app_task_propose(uuid, uuid, text, jsonb, text) to service_role;
grant execute on function public.app_task_start(uuid, uuid, text) to service_role;
grant execute on function public.app_task_close(uuid, uuid) to service_role;
grant execute on function public.app_task_check(uuid, uuid, jsonb) to service_role;
grant execute on function public.app_task_note(uuid, uuid, text) to service_role;
