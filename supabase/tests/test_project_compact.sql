-- Tests for 0029: summary cards (messages of kind 'compact'). Runs after test_mvp.sql, whose users and t_* helpers are still there.
do $$
declare p uuid; c uuid; n int; ai_n int; prev text; found int;
begin
  insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ('jon@example.com', '{"display_name":"Jon"}', now()), ('kim@example.com', '{"display_name":"Kim"}', now());
  insert into ids select split_part(email, '@', 1), id from auth.users where email in ('jon@example.com', 'kim@example.com');
  p := public.app_create_project(uid('jon'), 'Compact test');
  insert into public.project_members (project_id, user_id, role) values (p, uid('kim'), 'member');
  c := public.app_create_chat(uid('jon'), p, 'Long talk');

  -- a card is an assistant message; a person's message can't be one, and no other kind is accepted
  insert into public.messages (chat_id, author_id, role, kind, status, content) values (c, uid('jon'), 'user', 'message', 'done', 'real question');
  insert into public.messages (chat_id, role, kind, status, content, meta) values (c, 'assistant', 'compact', 'done', 'SECRET-CARD-TEXT', '{"from_seq":1,"to_seq":1,"count":1}');
  perform t_fails(format($q$insert into public.messages (chat_id, author_id, role, kind, status, content) values (%L, %L, 'user', 'compact', 'done', 'x')$q$, c, uid('jon')), 'messages_compact_is_assistant');
  perform t_fails(format($q$insert into public.messages (chat_id, role, kind, status, content) values (%L, 'assistant', 'whatever', 'done', 'x')$q$, c), 'messages_kind_check');
  -- the old kinds still work
  insert into public.messages (chat_id, role, kind, status, content) values (c, 'assistant', 'summary', 'done', 'a recap');

  -- clients can't write messages at all, so nobody can forge a card
  perform t_fails_as(uid('kim'), format($q$insert into public.messages (chat_id, role, kind, status, content) values (%L, 'assistant', 'compact', 'done', 'forged')$q$, c), 'permission denied');

  -- unread: Kim has read nothing since she joined, so the AI answers count, the card does not
  perform set_config('request.jwt.claim.sub', uid('kim')::text, true);
  insert into public.chat_reads (user_id, chat_id, last_seq) values (uid('kim'), c, 0) on conflict (user_id, chat_id) do update set last_seq = 0;
  set local role authenticated;
  select u.ai into ai_n from public.chat_unread u where u.chat_id = c;
  reset role;
  perform t_assert(ai_n = 1, format('the card is not an unread AI answer (only the recap counts), got %s', ai_n));

  -- the list preview skips the card even when it is the newest message
  insert into public.messages (chat_id, role, kind, status, content) values (c, 'assistant', 'compact', 'done', 'NEWEST-CARD');
  set local role authenticated;
  select left(preview, 40) into prev from public.chat_list(p) where id = c;
  reset role;
  perform t_assert(prev = 'a recap', format('preview is the last real message, got %L', prev));

  -- search never finds a card's text
  set local role authenticated;
  select count(*) into found from public.search_messages('CARD', p);
  reset role;
  perform t_assert(found = 0, 'search ignores cards');
  set local role authenticated;
  select count(*) into found from public.search_messages('real question', p);
  reset role;
  perform t_assert(found = 1, 'search still finds messages');

  -- a card is removed like any message of the chat, and goes with the project
  delete from public.messages where chat_id = c and content = 'NEWEST-CARD';
  perform t_assert((select count(*) from public.messages where chat_id = c and kind = 'compact') = 1, 'newest card removed (undo)');
  perform public.app_delete_project(uid('jon'), p);
  perform t_assert((select count(*) from public.messages where chat_id = c) = 0, 'cards go with the project');
end $$;
