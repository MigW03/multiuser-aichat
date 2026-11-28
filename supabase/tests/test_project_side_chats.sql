-- Tests for 0030: AI side chats. Runs after test_mvp.sql, whose users and t_* helpers are still there.
do $$
declare
  p uuid; main uuid; msg uuid; side uuid; card uuid; r record; st text; ai_n int; side2 uuid; side3 uuid; b boolean;
begin
  insert into auth.users (email, raw_user_meta_data, email_confirmed_at)
  values ('lea@example.com', '{"display_name":"Lea"}', now()), ('max@example.com', '{"display_name":"Max"}', now()),
         ('nia@example.com', '{"display_name":"Nia"}', now()), ('ora@example.com', '{"display_name":"Ora"}', now());
  insert into ids select split_part(email, '@', 1), id from auth.users where email in ('lea@example.com', 'max@example.com', 'nia@example.com', 'ora@example.com');
  p := public.app_create_project(uid('lea'), 'Side chat test');
  insert into public.project_members (project_id, user_id, role) values (p, uid('max'), 'member'), (p, uid('ora'), 'member');
  select id into main from public.chats where project_id = p and is_main;
  insert into public.messages (chat_id, author_id, role, kind, status, content) values (main, uid('lea'), 'user', 'message', 'done', 'let us plan pricing') returning id into msg;

  -- the setting: default automatic; host and admins change it; members and outsiders cannot; clients cannot call it
  perform t_assert((select ai_side_chats from public.projects where id = p) = 'auto', 'default is automatic');
  perform t_fails(format($q$select public.app_set_ai_side_chats(%L, %L, 'sometimes')$q$, uid('lea'), p), 'invalid_scope');
  perform t_fails(format($q$select public.app_set_ai_side_chats(%L, %L, 'off')$q$, uid('max'), p), 'forbidden');
  perform t_fails(format($q$select public.app_set_ai_side_chats(%L, %L, 'off')$q$, uid('nia'), p), 'not_found');
  perform t_fails_as(uid('lea'), format($q$select public.app_set_ai_side_chats(%L, %L, 'off')$q$, uid('lea'), p), 'permission denied');
  perform t_fails(format($q$update public.projects set ai_side_chats = 'sometimes' where id = %L$q$, p), 'projects_ai_side_chats_check');

  -- opening one (mode automatic): the chat, its card in the Project chat, and the note that starts it
  select * into r from public.app_start_side_chat(uid('lea'), main, msg, E'Pricing\npage', 'Plan the pricing page. First: list the tiers.', 'anthropic', 'claude-x', null);
  side := r.chat_id; card := r.card_id;
  perform t_assert((select parent_chat_id = main and created_by_ai and project_id = p and created_by = uid('lea') and source_message_id = msg and not is_main from public.chats where id = side), 'side chat is linked to the Project chat');
  perform t_assert((select title from public.chats where id = side) = 'Pricing page', 'title is one clean line');
  perform t_assert((select kind = 'side_chat' and role = 'assistant' and status = 'done' and chat_id = main and meta ->> 'chat_id' = side::text and meta ->> 'status' = 'working' and meta ->> 'paid_by' = uid('lea')::text from public.messages where id = card), 'card in the Project chat');
  perform t_assert((select kind = 'side_chat' and role = 'user' and status = 'pending' and author_id = uid('lea') and provider = 'anthropic' and model = 'claude-x' and meta ->> 'status' = 'origin' from public.messages where chat_id = side), 'the note starts the side chat under the person''s own key and model');
  perform t_assert((select count(*) from public.messages where chat_id = side) = 1, 'nothing else was written into the side chat');

  -- the list says it is working, and tells the AI tag and the parent
  perform set_config('request.jwt.claim.sub', uid('max')::text, true);
  set local role authenticated;
  select side_status, parent_chat_id = main and created_by_ai into st, b from public.chat_list(p) where id = side;
  reset role;
  perform t_assert(st = 'working' and b, format('chat_list: working, linked (got %s)', st));
  set local role authenticated;
  select side_status into st from public.chat_list(p) where id = main;
  reset role;
  perform t_assert(st is null, 'the Project chat has no side status');

  -- rules about who the parent can be
  perform t_fails(format($q$update public.chats set parent_chat_id = %L where id = %L$q$, side, main), 'invalid_scope');
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, 'Nested', 'x', 'anthropic', 'm', null)$q$, uid('lea'), side), 'not_allowed');
  perform t_fails(format($q$insert into public.chats (title, created_by, project_id, parent_chat_id) values ('x', %L, %L, %L)$q$, uid('lea'), p, side), 'invalid_scope');
  perform t_fails(format($q$insert into public.chats (title, created_by, parent_chat_id) values ('x', %L, %L)$q$, uid('lea'), main), 'invalid_scope');
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, 'Out', 'x', 'anthropic', 'm', null)$q$, uid('nia'), main), 'not_found');
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, '  ', 'x', 'anthropic', 'm', null)$q$, uid('lea'), main), 'invalid_name');
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, 'T', %L, 'anthropic', 'm', null)$q$, uid('lea'), main, repeat('x', 2001)), 'invalid_scope');
  perform t_fails_as(uid('lea'), format($q$select public.app_start_side_chat(%L, %L, null, 'T', 'x', 'anthropic', 'm', null)$q$, uid('lea'), main), 'permission denied');
  -- a message from another chat is not taken as the source
  select * into r from public.app_start_side_chat(uid('ora'), main, (select id from public.messages where chat_id = side limit 1), 'Foreign source', 'x', 'anthropic', 'm', null);
  perform t_assert((select source_message_id from public.chats where id = r.chat_id) is null, 'a source from another chat is dropped');

  -- the caps. Lea: 1 so far, 2 more fine, the 4th in an hour refused. (Ora has 1: the one above.)
  perform public.app_start_side_chat(uid('lea'), main, msg, 'Two', 'b', 'anthropic', 'm', null);
  perform public.app_start_side_chat(uid('lea'), main, msg, 'Three', 'b', 'anthropic', 'm', null);
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, 'Four', 'b', 'anthropic', 'm', null)$q$, uid('lea'), main), 'limit_person');
  -- busy chats now: 4 (Pricing, Foreign source, Two, Three). One more is fine, then the project cap.
  perform public.app_start_side_chat(uid('max'), main, null, 'Max one', 'b', 'anthropic', 'm', null);
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, 'Max two', 'b', 'anthropic', 'm', null)$q$, uid('max'), main), 'limit_project');
  -- a chat that finished is not busy any more
  update public.messages set status = 'done' where chat_id = side;
  select * into r from public.app_start_side_chat(uid('max'), main, null, 'Max two', 'b', 'anthropic', 'm', null);
  side2 := r.chat_id;
  perform t_assert(side2 is not null, 'room again after a side chat finished');

  -- status: open when idle, reported after a report and until someone says something new
  perform t_assert((select side_status from public.chat_list(p) where id = side) = 'open', 'idle side chat is open');
  insert into public.messages (chat_id, role, kind, status, content) values (side, 'assistant', 'message', 'done', 'work done');
  update public.chats set reported_seq = (select max(seq) from public.messages where chat_id = side) where id = side;
  perform t_assert((select side_status from public.chat_list(p) where id = side) = 'reported', 'reported');
  insert into public.messages (chat_id, author_id, role, kind, status, content) values (side, uid('lea'), 'user', 'message', 'done', 'one more thing');
  perform t_assert((select side_status from public.chat_list(p) where id = side) = 'open', 'writing again reopens it');

  -- unread: a side chat card is not an unread AI answer, a report is
  update public.projects set ai_side_chats = 'ask' where id = p;
  insert into public.chat_reads (user_id, chat_id, last_seq) values (uid('ora'), main, (select max(seq) from public.messages where chat_id = main)) on conflict (user_id, chat_id) do update set last_seq = excluded.last_seq;
  insert into public.messages (chat_id, role, kind, status, content, meta) values (main, 'assistant', 'side_chat', 'done', 'brief', jsonb_build_object('chat_id', side, 'title', 'x', 'status', 'working'));
  perform set_config('request.jwt.claim.sub', uid('ora')::text, true);
  set local role authenticated;
  select unread_ai into ai_n from public.chat_list(p) where id = main;
  reset role;
  perform t_assert(ai_n = 0, format('a side chat card is not unread AI (got %s)', ai_n));
  insert into public.messages (chat_id, role, kind, status, content, meta) values (main, 'assistant', 'report', 'done', 'decided things', jsonb_build_object('chat_id', side, 'title', 'x'));
  set local role authenticated;
  select unread_ai into ai_n from public.chat_list(p) where id = main;
  reset role;
  perform t_assert(ai_n = 1, format('a report is unread AI (got %s)', ai_n));
  perform t_fails(format($q$insert into public.messages (chat_id, author_id, role, kind, status, content) values (%L, %L, 'user', 'report', 'done', 'x')$q$, main, uid('lea')), 'messages_report_is_assistant');
  -- the preview skips cards
  perform set_config('request.jwt.claim.sub', uid('ora')::text, true);
  set local role authenticated;
  select left(preview, 20) into st from public.chat_list(p) where id = main;
  reset role;
  perform t_assert(st = 'decided things', format('preview shows the report, not the card (got %L)', st));

  -- mode ask: the AI offers, only the person it was for decides, once. (The side chats so far have finished their first answer.)
  update public.messages set status = 'done' where status = 'pending' and chat_id in (select id from public.chats where parent_chat_id = main);
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, 'Direct', 'b', 'anthropic', 'm', null)$q$, uid('ora'), main), 'not_allowed');
  perform public.app_propose_side_chat(uid('ora'), main, msg, 'Offered', 'Do the thing.', 'openai', 'gpt-x', 'high');
  card := (select id from public.messages where chat_id = main and meta ->> 'title' = 'Offered');
  perform t_assert((select meta ->> 'status' = 'proposed' and meta ->> 'chat_id' is null and content = 'Do the thing.' from public.messages where id = card), 'the offer is a card with no chat yet');
  perform t_fails(format($q$select public.app_dismiss_side_chat(%L, %L)$q$, uid('lea'), card), 'forbidden');
  perform t_fails(format($q$select * from public.app_start_side_chat(%L, %L, null, null, null, null, null, null, %L)$q$, uid('lea'), main, card), 'forbidden');
  perform t_fails(format($q$select * from public.app_start_side_chat(%L, %L, null, null, null, null, null, null, %L)$q$, uid('nia'), main, card), 'not_found');
  -- the cap for the person counts the offer once: Ora has 2 (the foreign source one and this offer), accepting must still work
  select * into r from public.app_start_side_chat(uid('ora'), main, null, null, null, null, null, null, card);
  side3 := r.chat_id;
  perform t_assert((select parent_chat_id = main and title = 'Offered' from public.chats where id = side3), 'accepted offer opens the chat with the card''s own title');
  perform t_assert((select meta ->> 'status' = 'working' and meta ->> 'chat_id' = side3::text from public.messages where id = card), 'the card now points at the chat');
  perform t_assert((select provider = 'openai' and model = 'gpt-x' and reasoning = 'high' from public.messages where chat_id = side3), 'the offer''s model is kept');
  perform t_fails(format($q$select * from public.app_start_side_chat(%L, %L, null, null, null, null, null, null, %L)$q$, uid('ora'), main, card), 'forbidden');
  -- "not now"
  perform public.app_propose_side_chat(uid('ora'), main, null, 'Nope', 'b', 'openai', 'gpt-x', null);
  card := (select id from public.messages where chat_id = main and meta ->> 'title' = 'Nope');
  perform public.app_dismiss_side_chat(uid('ora'), card);
  perform t_assert((select meta ->> 'status' from public.messages where id = card) = 'dismissed', 'dismissed');
  perform t_fails(format($q$select * from public.app_start_side_chat(%L, %L, null, null, null, null, null, null, %L)$q$, uid('ora'), main, card), 'forbidden');

  -- mode off
  update public.projects set ai_side_chats = 'off' where id = p;
  perform t_fails(format($q$select public.app_propose_side_chat(%L, %L, null, 'x', 'b', 'openai', 'm', null)$q$, uid('ora'), main), 'not_allowed');
  perform t_fails(format($q$select public.app_start_side_chat(%L, %L, null, 'x', 'b', 'openai', 'm', null)$q$, uid('ora'), main), 'not_allowed');

  -- deleting a side chat leaves its card in the Project chat; the project takes everything with it
  perform public.app_delete_chat(uid('lea'), side);
  perform t_assert((select count(*) from public.chats where id = side) = 0, 'side chat deleted');
  perform t_assert((select count(*) from public.messages where chat_id = main and kind = 'side_chat' and meta ->> 'chat_id' = side::text) >= 1, 'its card stays in the Project chat');
  perform public.app_delete_project(uid('lea'), p);
  perform t_assert((select count(*) from public.chats where project_id = p) = 0, 'project delete removes every chat');
end $$;
