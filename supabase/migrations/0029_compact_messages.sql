-- Auto compaction: a new kind of message, "compact", holds the AI's summary of the older part of a chat.
--
--   * It is an assistant message written by the server (clients cannot insert messages). The AI reads the newest finished
--     card instead of the messages it covers; people still see every original message.
--   * It is not a message people wrote, so it must not count as unread AI and must not be a chat's list preview.
--   * Its meta holds { from_seq, to_seq, count, since, until } (the 1 KB limit on meta still applies).
-- search_messages only reads kinds 'message' and 'summary' already, so cards never show in search.

-- The kind check was made inline in 0010, so its name is looked up instead of assumed.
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
alter table public.messages add constraint messages_kind_check check (kind in ('message', 'summary_request', 'summary', 'compact'));
alter table public.messages drop constraint if exists messages_compact_is_assistant;
alter table public.messages add constraint messages_compact_is_assistant check (kind <> 'compact' or role = 'assistant');

-- The newest card of a chat is read on every answer.
create index if not exists messages_compact_idx on public.messages (chat_id, seq desc) where kind = 'compact';

-- Unread: a card is not an AI answer someone missed.
create or replace view public.chat_unread with (security_invoker = true) as
select c.id as chat_id,
       (count(m.id) filter (where m.role = 'user' and m.kind = 'message' and m.author_id is distinct from (select auth.uid())))::int as people,
       (count(m.id) filter (where m.role = 'assistant' and m.status = 'done' and m.kind <> 'compact'))::int as ai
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

-- The list preview: the last real message, not a summary request and not a card (same columns as 0028, so it is replaced in place).
create or replace function public.chat_list(p_project uuid default null)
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
       where m.chat_id = c.id and m.status in ('done', 'streaming', 'pending', 'processing') and m.kind not in ('summary_request', 'compact')
       order by m.seq desc limit 1
    ) lm on true
    left join public.chat_unread u on u.chat_id = c.id
   where c.project_id is not distinct from p_project
$$;
revoke execute on function public.chat_list(uuid) from public, anon;
grant execute on function public.chat_list(uuid) to authenticated;
