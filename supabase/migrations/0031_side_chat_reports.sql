-- AI side chats, part 2B: the side chat reports back to the Project chat by itself.
--
--   * app_report_to_main: the AI in a side chat calls it (through the report_to_main tool) when its work is finished. It adds a
--     `report` card to the Project chat, a confirmation (`report`, status 'sent') in the side chat, moves the side chat's card to
--     'reported' and records how far the side chat had got (chats.reported_seq), so writing again reopens it.
--   * The confirmation is not an unread AI answer and not a list preview. The report in the Project chat is an unread AI answer.
-- No DROP statements: run it in one go. It can be run again.
-- Needs 0030 first.

-- The preview is the last real message: not a summary request, a card, or the "Reported" confirmation.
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
       where m.chat_id = c.id and m.status in ('done', 'streaming', 'pending', 'processing')
         and m.kind not in ('summary_request', 'compact', 'side_chat')
         and not (m.kind = 'report' and m.meta ->> 'status' is not distinct from 'sent')
       order by m.seq desc limit 1
    ) lm on true
    left join public.chat_unread u on u.chat_id = c.id
   where c.project_id is not distinct from p_project
$$;
revoke execute on function public.chat_list(uuid) from public, anon;
grant execute on function public.chat_list(uuid) to authenticated;

create or replace view public.chat_unread with (security_invoker = true) as
select c.id as chat_id,
       (count(m.id) filter (where m.role = 'user' and m.kind = 'message' and m.author_id is distinct from (select auth.uid())))::int as people,
       (count(m.id) filter (where m.role = 'assistant' and m.status = 'done' and m.kind not in ('compact', 'side_chat')
                              and not (m.kind = 'report' and m.meta ->> 'status' is not distinct from 'sent')))::int as ai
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

-- Server only (service role). p_content is the report as the server wrote it (Decided / Made / Open / Next).
-- The person is the one the AI was answering in the side chat: their key paid for the answer, and the report names them.
-- Codes: not_allowed (not a side chat the AI opened, or its Project chat is gone), not_found, invalid_scope, limit_report.
create or replace function public.app_report_to_main(p_user uuid, p_chat uuid, p_content text, p_provider text, p_model text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_chat public.chats;
  v_parent uuid;
  v_content text := trim(coalesce(p_content, ''));
  v_report uuid;
begin
  select * into v_chat from public.chats where id = p_chat for update;
  if not found or v_chat.parent_chat_id is null or v_chat.project_id is null then raise exception 'not_allowed'; end if;
  if public.project_role_of(p_user, v_chat.project_id) is null then raise exception 'not_found'; end if;
  select id into v_parent from public.chats where id = v_chat.parent_chat_id and is_main and project_id = v_chat.project_id;
  if v_parent is null then raise exception 'not_allowed'; end if;
  if char_length(v_content) not between 1 and 4000 then raise exception 'invalid_scope'; end if;
  -- the side chat row is locked above, so two reports at once cannot both pass this cap
  if (select count(*) from public.messages m
       where m.chat_id = v_parent and m.kind = 'report' and m.meta ->> 'chat_id' = p_chat::text and m.created_at > now() - interval '1 hour') >= 3 then
    raise exception 'limit_report';
  end if;

  insert into public.messages (chat_id, role, kind, status, content, provider, model, key_user_id, meta)
  values (v_parent, 'assistant', 'report', 'done', v_content, p_provider, p_model, p_user,
          jsonb_build_object('chat_id', p_chat, 'title', v_chat.title, 'status', 'reported', 'paid_by', p_user))
  returning id into v_report;

  -- the confirmation inside the side chat
  insert into public.messages (chat_id, role, kind, status, content, provider, model, key_user_id, meta)
  values (p_chat, 'assistant', 'report', 'done', v_content, p_provider, p_model, p_user,
          jsonb_build_object('chat_id', v_parent, 'title', (select title from public.chats where id = v_parent), 'status', 'sent', 'paid_by', p_user));

  update public.messages set meta = jsonb_set(meta, '{status}', '"reported"')
   where chat_id = v_parent and kind = 'side_chat' and role = 'assistant' and meta ->> 'chat_id' = p_chat::text;
  -- everything up to here (including the answer being written now) is covered by the report
  update public.chats set reported_seq = (select max(seq) from public.messages where chat_id = p_chat) where id = p_chat;
  return v_report;
end;
$$;
revoke execute on function public.app_report_to_main(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.app_report_to_main(uuid, uuid, text, text, text) to service_role;
