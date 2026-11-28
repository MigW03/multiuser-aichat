-- One continuous "Project chat" per project, plus the existing chats as side chats.
--
--   * chats.is_main marks the project chat. At most one per project, and only a project can have one.
--   * New projects get their project chat when they are created (app_create_project). Existing projects get one here.
--   * The project chat can't be renamed, deleted or pinned. It goes away only with its project (cascade).
--     The checks live here, not just in the UI.
--   * chat_list returns is_main so the app can show the project chat on its own.
-- Safe to run twice: the backfill only adds a project chat to projects that have none.

alter table public.chats add column if not exists is_main boolean not null default false;
alter table public.chats drop constraint if exists chats_main_in_project;
alter table public.chats add constraint chats_main_in_project check (not is_main or project_id is not null);
create unique index if not exists chats_one_main_per_project on public.chats (project_id) where is_main;

-- Backfill: every project with no project chat yet gets one. Its other chats stay as they are (side chats).
insert into public.chats (title, created_by, project_id, is_main, created_at)
select 'Project chat', p.created_by, p.id, true, p.created_at
  from public.projects p
 where not exists (select 1 from public.chats c where c.project_id = p.id and c.is_main);

-- ------------------------------------------------ server-only functions (service role): same bodies as 0010 plus the main chat
create or replace function public.app_create_project(p_user uuid, p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_id uuid;
begin
  if char_length(v_name) not between 1 and 60 then raise exception 'invalid_name'; end if;
  insert into public.projects (name, created_by) values (v_name, p_user) returning id into v_id;
  insert into public.project_members (project_id, user_id, role) values (v_id, p_user, 'host');
  insert into public.chats (title, created_by, project_id, is_main) values ('Project chat', p_user, v_id, true);
  return v_id;
end;
$$;

create or replace function public.app_rename_chat(p_user uuid, p_chat uuid, p_title text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_title text := trim(coalesce(p_title, ''));
begin
  if char_length(v_title) not between 1 and 80 then raise exception 'invalid_name'; end if;
  if not public.user_can_access_chat(p_user, p_chat) then raise exception 'not_found'; end if;
  if exists (select 1 from public.chats where id = p_chat and is_main) then raise exception 'forbidden'; end if;
  update public.chats set title = v_title where id = p_chat;
  return v_title;
end;
$$;

-- Project chats: their creator or an admin/host. Home chats: their creator. Never the project chat.
create or replace function public.app_delete_chat(p_user uuid, p_chat uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_chat public.chats;
begin
  if not public.user_can_access_chat(p_user, p_chat) then raise exception 'not_found'; end if;
  select * into v_chat from public.chats where id = p_chat;
  if v_chat.is_main then raise exception 'forbidden'; end if;
  if v_chat.created_by <> p_user
     and (v_chat.project_id is null or public.project_role_of(p_user, v_chat.project_id) not in ('host', 'admin')) then
    raise exception 'forbidden';
  end if;
  delete from public.chats where id = p_chat;
end;
$$;

-- Same grants as before: create or replace keeps them, restated so this file stands on its own.
revoke execute on function
  public.app_create_project(uuid, text), public.app_rename_chat(uuid, uuid, text), public.app_delete_chat(uuid, uuid)
  from public, anon, authenticated;
grant execute on function
  public.app_create_project(uuid, text), public.app_rename_chat(uuid, uuid, text), public.app_delete_chat(uuid, uuid)
  to service_role;

-- ------------------------------------------------ pins: not the project chat
drop policy if exists chat_pins_insert on public.chat_pins;
create policy chat_pins_insert on public.chat_pins for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and public.is_chat_member(chat_id)
    and not exists (select 1 from public.chats c where c.id = chat_id and c.is_main)
  );
-- A pin on a project chat that was made before this (not possible through the app) goes too.
delete from public.chat_pins where chat_id in (select id from public.chats where is_main);

-- ------------------------------------------------ chat_list: adds is_main (the return type changes, so the function is recreated)
drop function if exists public.chat_list(uuid);
create function public.chat_list(p_project uuid default null)
returns table (
  id uuid, title text, project_id uuid, created_by uuid, created_at timestamptz,
  last_message_at timestamptz, preview text, preview_role text, preview_author uuid,
  member_count int, pinned boolean, unread_people int, unread_ai int, is_main boolean
)
language sql stable security invoker set search_path = '' as $$
  select c.id, c.title, c.project_id, c.created_by, c.created_at,
         coalesce(lm.created_at, c.created_at),
         left(lm.content, 160), lm.role, lm.author_id,
         (select count(*)::int from public.chat_members cm where cm.chat_id = c.id),
         exists (select 1 from public.chat_pins p where p.chat_id = c.id and p.user_id = (select auth.uid())),
         coalesce(u.people, 0), coalesce(u.ai, 0), c.is_main
    from public.chats c
    left join lateral (
      select m.created_at, m.content, m.role, m.author_id
        from public.messages m
       where m.chat_id = c.id and m.status in ('done', 'streaming', 'pending', 'processing') and m.kind <> 'summary_request'
       order by m.seq desc limit 1
    ) lm on true
    left join public.chat_unread u on u.chat_id = c.id
   where c.project_id is not distinct from p_project
$$;
revoke execute on function public.chat_list(uuid) from public, anon;
grant execute on function public.chat_list(uuid) to authenticated;
