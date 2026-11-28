-- AI side chats: the AI in a project's Project chat can open a side chat for a topic that needs its own space, and later
-- (part 2B) the side chat reports back to the Project chat by itself.
--
--   * projects.ai_side_chats: 'auto' (the AI opens them), 'ask' (it offers, the person decides) or 'off'. Host and admins set it.
--   * chats.parent_chat_id: a side chat the AI opened points at its Project chat (same project, never a side chat of a side chat).
--     chats.source_message_id: the message that led to it. chats.created_by_ai: shown as an "AI" tag. chats.reported_seq: how far
--     the chat had got when it last reported (set by part 2B).
--   * Message kinds 'side_chat' (a card in the Project chat, and the note a side chat starts with) and 'report' (part 2B).
--   * The limits (3 per person per hour, 5 busy per project) and the checks live in the functions below, behind one lock per
--     project, so two starts at the same moment cannot both get past a cap. Clients cannot write chats or messages; only the
--     server calls these functions, as the service role, naming the acting person.
--
-- RUN IN THREE PARTS, in this order. Part 2 has DROP statements: run it on its own (the Supabase MCP hangs on a top-level DROP).
-- Every part can be run again.

-- ================================================================== PART 1: columns, constraints, trigger (no DROP)
alter table public.projects add column if not exists ai_side_chats text not null default 'auto';
alter table public.chats add column if not exists parent_chat_id uuid references public.chats (id) on delete set null;
alter table public.chats add column if not exists source_message_id uuid references public.messages (id) on delete set null;
alter table public.chats add column if not exists created_by_ai boolean not null default false;
alter table public.chats add column if not exists reported_seq bigint;
create index if not exists chats_parent_idx on public.chats (parent_chat_id) where parent_chat_id is not null;

-- A side chat points at the Project chat of its own project. Checked on every write; the unique and check rules in 0028 stay.
create or replace function public.chats_check_parent() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.parent_chat_id is null then return new; end if;
  if new.is_main or new.parent_chat_id = new.id then raise exception 'invalid_scope'; end if;
  if not exists (select 1 from public.chats p where p.id = new.parent_chat_id and p.is_main and p.project_id is not null and p.project_id = new.project_id) then
    raise exception 'invalid_scope';
  end if;
  return new;
end;
$$;
revoke execute on function public.chats_check_parent() from public, anon, authenticated;
drop trigger if exists chats_check_parent on public.chats;
create trigger chats_check_parent before insert or update of parent_chat_id, project_id, is_main on public.chats
  for each row execute function public.chats_check_parent();

-- ================================================================== PART 2: DROP statements. Run this part by itself.
alter table public.projects drop constraint if exists projects_ai_side_chats_check;
alter table public.projects add constraint projects_ai_side_chats_check check (ai_side_chats in ('auto', 'ask', 'off'));

-- New message kinds (the check was made inline in 0010 and replaced in 0029, so it is looked up by what it says).
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.messages'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%summary_request%'
  loop
    execute format('alter table public.messages drop constraint %I', c);
  end loop;
end $$;
alter table public.messages add constraint messages_kind_check check (kind in ('message', 'summary_request', 'summary', 'compact', 'side_chat', 'report'));
alter table public.messages drop constraint if exists messages_report_is_assistant;
alter table public.messages add constraint messages_report_is_assistant check (kind <> 'report' or role = 'assistant');

-- chat_list returns three more columns, so it is dropped and made again.
drop function if exists public.chat_list(uuid);

-- ================================================================== PART 3: views and functions (no DROP)
create or replace function public.chat_list(p_project uuid default null)
returns table (
  id uuid, title text, project_id uuid, created_by uuid, created_at timestamptz,
  last_message_at timestamptz, preview text, preview_role text, preview_author uuid,
  member_count int, pinned boolean, unread_people int, unread_ai int, is_main boolean,
  parent_chat_id uuid, created_by_ai boolean, side_status text
)
language sql stable security invoker set search_path = '' as $$
  select c.id, c.title, c.project_id, c.created_by, c.created_at,
         coalesce(lm.created_at, c.created_at),
         left(lm.content, 160), lm.role, lm.author_id,
         (select count(*)::int from public.chat_members cm where cm.chat_id = c.id),
         exists (select 1 from public.chat_pins p where p.chat_id = c.id and p.user_id = (select auth.uid())),
         coalesce(u.people, 0), coalesce(u.ai, 0), c.is_main,
         c.parent_chat_id, c.created_by_ai,
         case
           when c.parent_chat_id is null then null
           when exists (select 1 from public.messages w where w.chat_id = c.id and w.status in ('pending', 'processing', 'streaming')) then 'working'
           when c.reported_seq is not null
                and not exists (select 1 from public.messages n where n.chat_id = c.id and n.kind in ('message', 'summary') and n.status = 'done' and n.seq > c.reported_seq) then 'reported'
           else 'open'
         end
    from public.chats c
    left join lateral (
      select m.created_at, m.content, m.role, m.author_id
        from public.messages m
       where m.chat_id = c.id and m.status in ('done', 'streaming', 'pending', 'processing') and m.kind not in ('summary_request', 'compact', 'side_chat')
       order by m.seq desc limit 1
    ) lm on true
    left join public.chat_unread u on u.chat_id = c.id
   where c.project_id is not distinct from p_project
$$;
revoke execute on function public.chat_list(uuid) from public, anon;
grant execute on function public.chat_list(uuid) to authenticated;

-- Unread: a side chat card is not an AI answer someone missed. A report is.
create or replace view public.chat_unread with (security_invoker = true) as
select c.id as chat_id,
       (count(m.id) filter (where m.role = 'user' and m.kind = 'message' and m.author_id is distinct from (select auth.uid())))::int as people,
       (count(m.id) filter (where m.role = 'assistant' and m.status = 'done' and m.kind not in ('compact', 'side_chat')))::int as ai
  from public.chats c
  left join public.messages m
    on m.chat_id = c.id
   and m.seq > coalesce(
         (select r.last_seq from public.chat_reads r where r.chat_id = c.id and r.user_id = (select auth.uid())),
         (select coalesce(max(m2.seq), 0) from public.messages m2
           where m2.chat_id = c.id
             and m2.created_at <= coalesce(
                   (select pm.joined_at from public.project_members pm where pm.project_id = c.project_id and pm.user_id = (select auth.uid())),
                   (select cm.joined_at from public.chat_members cm where cm.chat_id = c.id and cm.user_id = (select auth.uid())))))
 group by c.id;
grant select on public.chat_unread to authenticated;
revoke all on public.chat_unread from anon;

-- ------------------------------------------------ server-only functions (service role). Codes: not_found, forbidden,
-- not_allowed (the mode or the chat does not allow it), limit_person, limit_project, invalid_name, invalid_scope.

-- Host and admins choose how the AI may open side chats.
create or replace function public.app_set_ai_side_chats(p_user uuid, p_project uuid, p_mode text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_mode is null or p_mode not in ('auto', 'ask', 'off') then raise exception 'invalid_scope'; end if;
  if public.project_role_of(p_user, p_project) is null then raise exception 'not_found'; end if;
  if public.project_role_of(p_user, p_project) not in ('host', 'admin') then raise exception 'forbidden'; end if;
  update public.projects set ai_side_chats = p_mode where id = p_project;
end;
$$;

-- The checks every start, offer and accept go through. Takes the project's lock (held until the call ends) so the caps cannot be raced.
-- p_for: 'start' (the AI opens one: mode auto), 'propose' (the AI offers one: mode ask), 'open' (the person accepted an offer).
-- p_card: the offer being accepted, which does not count against the person's own cap a second time.
create or replace function public.side_chat_gate(p_user uuid, p_main uuid, p_for text, p_card uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_chat public.chats;
  v_mode text;
begin
  select * into v_chat from public.chats where id = p_main;
  if not found or not v_chat.is_main or v_chat.project_id is null then raise exception 'not_allowed'; end if;
  select ai_side_chats into v_mode from public.projects where id = v_chat.project_id for update;
  if public.project_role_of(p_user, v_chat.project_id) is null then raise exception 'not_found'; end if;
  if v_mode = 'off' or (p_for = 'start' and v_mode <> 'auto') or (p_for = 'propose' and v_mode <> 'ask') then raise exception 'not_allowed'; end if;
  if (select count(*) from public.messages m join public.chats c on c.id = m.chat_id
       where c.project_id = v_chat.project_id and m.kind = 'side_chat' and m.role = 'assistant'
         and m.meta ->> 'paid_by' = p_user::text and m.created_at > now() - interval '1 hour'
         and m.id is distinct from p_card) >= 3 then
    raise exception 'limit_person';
  end if;
  if p_for <> 'propose' and (select count(*) from public.chats c
       where c.project_id = v_chat.project_id and c.parent_chat_id is not null
         and exists (select 1 from public.messages w where w.chat_id = c.id and w.status in ('pending', 'processing', 'streaming'))) >= 5 then
    raise exception 'limit_project';
  end if;
  return v_chat.project_id;
end;
$$;

-- The AI offers a side chat (mode ask): a card in the Project chat that only the person it was for can answer.
create or replace function public.app_propose_side_chat(
  p_user uuid, p_main uuid, p_source uuid, p_title text, p_brief text, p_provider text, p_model text, p_reasoning text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_title text := left(trim(regexp_replace(coalesce(p_title, ''), '[[:cntrl:]]+', ' ', 'g')), 80);
  v_brief text := trim(coalesce(p_brief, ''));
  v_card uuid;
begin
  if char_length(v_title) < 1 then raise exception 'invalid_name'; end if;
  if char_length(v_brief) not between 1 and 2000 then raise exception 'invalid_scope'; end if;
  perform public.side_chat_gate(p_user, p_main, 'propose');
  insert into public.messages (chat_id, role, kind, status, content, provider, model, reasoning, key_user_id, meta)
  values (p_main, 'assistant', 'side_chat', 'done', v_brief, p_provider, p_model, p_reasoning, p_user,
          jsonb_strip_nulls(jsonb_build_object('title', v_title, 'status', 'proposed', 'paid_by', p_user,
            'source', (select m.id from public.messages m where m.id = p_source and m.chat_id = p_main))))
  returning id into v_card;
  return v_card;
end;
$$;

-- Opens the side chat: now (mode auto) or after the person said yes to an offer (p_card). Returns the new chat, its card in the
-- Project chat, and the note that starts it. The note is a pending message for the person's AI run (their key and model).
create or replace function public.app_start_side_chat(
  p_user uuid, p_main uuid, p_source uuid, p_title text, p_brief text, p_provider text, p_model text, p_reasoning text, p_card uuid default null
) returns table (chat_id uuid, card_id uuid)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_title text;
  v_brief text;
  v_provider text := p_provider;
  v_model text := p_model;
  v_reasoning text := p_reasoning;
  v_source uuid := p_source;
  v_project uuid;
  v_main_title text;
  v_chat uuid;
  v_card uuid := p_card;
  v_old public.messages;
begin
  if p_card is not null then
    -- Accepting an offer: only the person it was for, and only while it is still on offer. Its words are the card's own.
    select * into v_old from public.messages where id = p_card and chat_id = p_main and kind = 'side_chat' and role = 'assistant';
    if not found or not public.user_can_access_chat(p_user, p_main) then raise exception 'not_found'; end if;
    if v_old.meta ->> 'status' is distinct from 'proposed' or v_old.meta ->> 'paid_by' is distinct from p_user::text then raise exception 'forbidden'; end if;
    v_title := v_old.meta ->> 'title';
    v_brief := v_old.content;
    v_provider := v_old.provider;
    v_model := v_old.model;
    v_reasoning := v_old.reasoning;
    v_source := nullif(v_old.meta ->> 'source', '')::uuid;
  else
    v_title := left(trim(regexp_replace(coalesce(p_title, ''), '[[:cntrl:]]+', ' ', 'g')), 80);
    v_brief := trim(coalesce(p_brief, ''));
  end if;
  if char_length(v_title) < 1 then raise exception 'invalid_name'; end if;
  if char_length(v_brief) not between 1 and 2000 then raise exception 'invalid_scope'; end if;

  v_project := public.side_chat_gate(p_user, p_main, case when p_card is null then 'start' else 'open' end, p_card);
  select title into v_main_title from public.chats where id = p_main;
  if v_source is not null and not exists (select 1 from public.messages m where m.id = v_source and m.chat_id = p_main) then v_source := null; end if;

  insert into public.chats (title, created_by, project_id, parent_chat_id, source_message_id, created_by_ai)
  values (v_title, p_user, v_project, p_main, v_source, true)
  returning id into v_chat;

  if p_card is null then
    insert into public.messages (chat_id, role, kind, status, content, provider, model, reasoning, key_user_id, meta)
    values (p_main, 'assistant', 'side_chat', 'done', v_brief, v_provider, v_model, v_reasoning, p_user,
            jsonb_strip_nulls(jsonb_build_object('chat_id', v_chat, 'title', v_title, 'status', 'working', 'paid_by', p_user, 'source', v_source)))
    returning id into v_card;
  else
    update public.messages set meta = jsonb_strip_nulls(jsonb_build_object('chat_id', v_chat, 'title', v_title, 'status', 'working', 'paid_by', p_user, 'source', v_source))
     where id = v_card;
  end if;

  insert into public.messages (chat_id, author_id, role, kind, status, content, provider, model, reasoning, meta)
  values (v_chat, p_user, 'user', 'side_chat', 'pending', v_brief, v_provider, v_model, v_reasoning,
          jsonb_strip_nulls(jsonb_build_object('chat_id', p_main, 'title', v_main_title, 'status', 'origin', 'paid_by', p_user, 'source', v_source)));

  return query select v_chat, v_card;
end;
$$;

-- "Not now" on an offer. Only the person it was for.
create or replace function public.app_dismiss_side_chat(p_user uuid, p_card uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old public.messages;
begin
  select * into v_old from public.messages where id = p_card and kind = 'side_chat' and role = 'assistant';
  if not found or not public.user_can_access_chat(p_user, v_old.chat_id) then raise exception 'not_found'; end if;
  if v_old.meta ->> 'status' is distinct from 'proposed' or v_old.meta ->> 'paid_by' is distinct from p_user::text then raise exception 'forbidden'; end if;
  update public.messages set meta = jsonb_set(meta, '{status}', '"dismissed"') where id = p_card;
end;
$$;

revoke execute on function
  public.app_set_ai_side_chats(uuid, uuid, text),
  public.side_chat_gate(uuid, uuid, text, uuid),
  public.app_propose_side_chat(uuid, uuid, uuid, text, text, text, text, text),
  public.app_start_side_chat(uuid, uuid, uuid, text, text, text, text, text, uuid),
  public.app_dismiss_side_chat(uuid, uuid)
  from public, anon, authenticated;
grant execute on function
  public.app_set_ai_side_chats(uuid, uuid, text),
  public.side_chat_gate(uuid, uuid, text, uuid),
  public.app_propose_side_chat(uuid, uuid, uuid, text, text, text, text, text),
  public.app_start_side_chat(uuid, uuid, uuid, text, text, text, text, text, uuid),
  public.app_dismiss_side_chat(uuid, uuid)
  to service_role;
