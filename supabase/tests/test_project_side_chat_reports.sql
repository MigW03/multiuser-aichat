-- Tests for 0031: a side chat reports back to the Project chat. Runs after test_project_side_chats.sql (same session).
do $$
declare
  p uuid; main uuid; side uuid; plain uuid; r record; rep uuid; ai_n int; st text; pv text; n int;
begin
  insert into auth.users (email, raw_user_meta_data, email_confirmed_at)
  values ('pam@example.com', '{"display_name":"Pam"}', now()), ('rex@example.com', '{"display_name":"Rex"}', now()), ('sue@example.com', '{"display_name":"Sue"}', now());
  insert into ids select split_part(email, '@', 1), id from auth.users where email in ('pam@example.com', 'rex@example.com', 'sue@example.com');
  p := public.app_create_project(uid('pam'), 'Report test');
  insert into public.project_members (project_id, user_id, role) values (p, uid('rex'), 'member');
  select id into main from public.chats where project_id = p and is_main;
  select * into r from public.app_start_side_chat(uid('pam'), main, null, 'Landing page', 'Build it.', 'anthropic', 'm', null);
  side := r.chat_id;
  update public.messages set status = 'done' where chat_id = side;
  insert into public.messages (chat_id, role, kind, status, content) values (side, 'assistant', 'message', 'done', 'Here is the page.');
  -- the answer that makes the report is still being written when it calls the tool
  insert into public.messages (chat_id, role, kind, status, content) values (side, 'assistant', 'message', 'streaming', '');

  -- reporting: a card in the Project chat, a confirmation here, the side chat's card moves to reported
  rep := public.app_report_to_main(uid('pam'), side, E'**Decided**\n- Use the blue theme', 'anthropic', 'm');
  perform t_assert((select chat_id = main and role = 'assistant' and kind = 'report' and status = 'done' and key_user_id = uid('pam') and meta ->> 'chat_id' = side::text and meta ->> 'title' = 'Landing page' and meta ->> 'status' = 'reported' from public.messages where id = rep), 'report card in the Project chat');
  perform t_assert((select count(*) from public.messages where chat_id = side and kind = 'report' and meta ->> 'status' = 'sent' and meta ->> 'chat_id' = main::text) = 1, 'confirmation inside the side chat');
  perform t_assert((select meta ->> 'status' from public.messages where chat_id = main and kind = 'side_chat' and meta ->> 'chat_id' = side::text) = 'reported', 'the side chat card says reported');
  perform t_assert((select reported_seq from public.chats where id = side) = (select max(seq) from public.messages where chat_id = side), 'it records how far the chat had got');

  -- status: reported once the answer that reported has finished, open again when someone writes
  update public.messages set status = 'done', content = 'Reported.' where chat_id = side and status = 'streaming';
  perform t_assert((select side_status from public.chat_list(p) where id = side) = 'reported', 'reported after the answer is done');
  insert into public.messages (chat_id, author_id, role, kind, status, content) values (side, uid('rex'), 'user', 'message', 'done', 'what about dark mode?');
  perform t_assert((select side_status from public.chat_list(p) where id = side) = 'open', 'writing again reopens it');
  insert into public.messages (chat_id, author_id, role, kind, status, content) values (side, uid('rex'), 'user', 'message', 'pending', 'and the footer');
  perform t_assert((select side_status from public.chat_list(p) where id = side) = 'working', 'a waiting message makes it working');
  update public.messages set status = 'done' where chat_id = side;

  -- it can report again as a new card, up to three an hour
  perform public.app_report_to_main(uid('rex'), side, '**Made**' || E'\n- Dark theme note', 'anthropic', 'm');
  perform public.app_report_to_main(uid('rex'), side, '**Next**' || E'\n- Ship', 'anthropic', 'm');
  perform t_assert((select count(*) from public.messages where chat_id = main and kind = 'report') = 3, 'three report cards');
  perform t_fails(format($q$select public.app_report_to_main(%L, %L, 'again', 'anthropic', 'm')$q$, uid('rex'), side), 'limit_report');

  -- who and what may report
  select id into plain from public.chats where project_id = p and is_main;
  perform t_fails(format($q$select public.app_report_to_main(%L, %L, 'x', 'anthropic', 'm')$q$, uid('pam'), main), 'not_allowed');
  perform t_fails(format($q$select public.app_report_to_main(%L, %L, 'x', 'anthropic', 'm')$q$, uid('pam'), public.app_create_chat(uid('pam'), p, 'Ordinary side chat')), 'not_allowed');
  perform t_fails(format($q$select public.app_report_to_main(%L, %L, 'x', 'anthropic', 'm')$q$, uid('sue'), side), 'not_found');
  perform t_fails(format($q$select public.app_report_to_main(%L, %L, '   ', 'anthropic', 'm')$q$, uid('pam'), side), 'invalid_scope');
  perform t_fails(format($q$select public.app_report_to_main(%L, %L, %L, 'anthropic', 'm')$q$, uid('pam'), side, repeat('x', 4001)), 'invalid_scope');
  perform t_fails_as(uid('pam'), format($q$select public.app_report_to_main(%L, %L, 'x', 'anthropic', 'm')$q$, uid('pam'), side), 'permission denied');

  -- unread: the report in the Project chat is an unread AI answer for the others, the confirmation in the side chat is not
  delete from public.chat_reads where user_id = uid('rex');
  insert into public.chat_reads (user_id, chat_id, last_seq) values (uid('rex'), main, 0), (uid('rex'), side, (select max(seq) from public.messages where chat_id = side) - 1);
  perform set_config('request.jwt.claim.sub', uid('rex')::text, true);
  set local role authenticated;
  select unread_ai into ai_n from public.chat_list(p) where id = main;
  reset role;
  perform t_assert(ai_n >= 3, format('reports are unread AI in the Project chat (got %s)', ai_n));
  set local role authenticated;
  select unread_ai, left(preview, 40) into ai_n, pv from public.chat_list(p) where id = side;
  reset role;
  perform t_assert(ai_n = 0, format('the confirmation is not an unread AI answer (got %s)', ai_n));
  perform t_assert(pv is not null and pv not like '%Ship%', format('the preview is not the confirmation (got %L)', pv));

  -- deleting the side chat leaves the reports in the Project chat
  perform public.app_delete_chat(uid('pam'), side);
  perform t_assert((select count(*) from public.messages where chat_id = main and kind = 'report') = 3, 'reports stay in the Project chat after the side chat is deleted');
  perform public.app_delete_project(uid('pam'), p);
end $$;
