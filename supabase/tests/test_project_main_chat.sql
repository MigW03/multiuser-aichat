-- Tests for 0028: the project chat. Runs after test_mvp.sql, whose users and t_* helpers are still there.
do $$
declare p uuid; main uuid; side uuid; n int;
begin
  insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ('hal@example.com', '{"display_name":"Hal"}', now()), ('ivy@example.com', '{"display_name":"Ivy"}', now());
  insert into ids select split_part(email, '@', 1), id from auth.users where email in ('hal@example.com', 'ivy@example.com');

  -- a new project comes with exactly one project chat, created by its host
  p := public.app_create_project(uid('hal'), 'Main chat test');
  select id into main from public.chats where project_id = p and is_main;
  perform t_assert(main is not null, 'a new project has a project chat');
  perform t_assert((select count(*) from public.chats where project_id = p and is_main) = 1, 'exactly one project chat');
  perform t_assert((select title from public.chats where id = main) = 'Project chat', 'titled Project chat');
  perform t_assert((select created_by from public.chats where id = main) = uid('hal'), 'created by the host');
  perform t_assert((select count(*) from public.chat_members where chat_id = main) = 0, 'no chat_members on a project chat');

  -- side chats are not main, and only one project chat per project is possible
  side := public.app_create_chat(uid('hal'), p, 'Side topic');
  perform t_assert(not (select is_main from public.chats where id = side), 'side chats are not main');
  perform t_fails(format($q$insert into public.chats (title, created_by, project_id, is_main) values ('Second', %L, %L, true)$q$, uid('hal'), p), 'chats_one_main_per_project');
  perform t_fails(format($q$insert into public.chats (title, created_by, is_main) values ('Home main', %L, true)$q$, uid('hal')), 'chats_main_in_project');

  -- the project chat can't be renamed or deleted, by the host or anyone else; side chats still can
  perform t_fails(format($q$select public.app_rename_chat(%L, %L, 'Nope')$q$, uid('hal'), main), 'forbidden');
  perform t_fails(format($q$select public.app_delete_chat(%L, %L)$q$, uid('hal'), main), 'forbidden');
  perform t_assert((select count(*) from public.chats where id = main) = 1, 'still there after a delete attempt');
  perform t_assert(public.app_rename_chat(uid('hal'), side, 'Renamed') = 'Renamed', 'side chat renames');
  perform t_fails(format($q$select public.app_rename_chat(%L, %L, 'x')$q$, uid('ivy'), main), 'not_found');
  perform public.app_delete_chat(uid('hal'), side);
  perform t_assert((select count(*) from public.chats where id = side) = 0, 'side chat deletes');

  -- members see it, outsiders do not; chat_list tells which one it is
  insert into public.project_members (project_id, user_id, role) values (p, uid('ivy'), 'member');
  perform t_assert(t_count_as(uid('ivy'), format('select 1 from public.chats where id = %L', main)) = 1, 'a member sees the project chat');
  perform set_config('request.jwt.claim.sub', uid('ivy')::text, true);
  set local role authenticated;
  select count(*) into n from public.chat_list(p) where is_main and id = main;
  reset role;
  perform t_assert(n = 1, 'chat_list marks the project chat');

  -- nobody pins the project chat; a side chat still pins
  perform t_fails_as(uid('ivy'), format($q$insert into public.chat_pins (user_id, chat_id) values (%L, %L)$q$, uid('ivy'), main), 'row-level security');
  side := public.app_create_chat(uid('hal'), p, 'Pin me');
  perform set_config('request.jwt.claim.sub', uid('ivy')::text, true);
  set local role authenticated;
  insert into public.chat_pins (user_id, chat_id) values (uid('ivy'), side);
  reset role;
  perform t_assert((select count(*) from public.chat_pins where chat_id = side) = 1, 'a side chat pins');

  -- the project chat goes only with its project
  perform public.app_delete_project(uid('hal'), p);
  perform t_assert((select count(*) from public.chats where project_id = p) = 0, 'project chat removed with the project');
end $$;

-- the backfill is safe to run again: a project that already has a project chat gets no second one
do $$
declare p uuid := public.app_create_project(uid('hal'), 'Backfill test'); n int;
begin
  delete from public.chats where project_id = p and is_main;
  perform t_assert((select count(*) from public.chats where project_id = p and is_main) = 0, 'project chat removed for the test');
  for i in 1..2 loop
    insert into public.chats (title, created_by, project_id, is_main, created_at)
    select 'Project chat', pr.created_by, pr.id, true, pr.created_at
      from public.projects pr
     where not exists (select 1 from public.chats c where c.project_id = pr.id and c.is_main);
  end loop;
  select count(*) into n from public.chats where project_id = p and is_main;
  perform t_assert(n = 1, 'backfill adds one project chat, once');
end $$;
