-- Tests for 0033: tasks. Runs after test_mvp.sql, whose users and t_* helpers are still there.
do $$
declare
  p uuid; c uuid; own uuid; a uuid; b uuid; d uuid;
  v_brief jsonb := '{"scope":"Cart","done":[{"t":"Cart exists"},{"t":"Pay works"}]}';
begin
  p := public.app_create_project(uid('ana'), 'Task project');
  insert into public.project_members (project_id, user_id, role) values (p, uid('ben'), 'member');
  select id into c from public.chats where project_id = p and is_main;

  -- the brief: members of the chat only, checked, one draft at a time
  a := public.app_task_propose(uid('ana'), c, 'Guest checkout', v_brief, 'canvas');
  perform t_assert((select state = 'draft' and project_id = p and created_by = uid('ana') and started_by is null from public.project_tasks where id = a), 'the brief waits');
  perform t_fails(format($q$select public.app_task_propose(%L, %L, 'x', '{"done":[]}', 'canvas')$q$, uid('cara'), c), 'not_found');
  perform t_fails(format($q$select public.app_task_propose(%L, %L, '', '{"done":[]}', 'canvas')$q$, uid('ana'), c), 'invalid_scope');
  perform t_fails(format($q$select public.app_task_propose(%L, %L, 'x', '{}', 'canvas')$q$, uid('ana'), c), 'invalid_scope');
  perform t_fails(format($q$select public.app_task_propose(%L, %L, 'x', '{"done":[]}', 'paper')$q$, uid('ana'), c), 'invalid_scope');
  perform t_fails(format($q$select public.app_task_propose(%L, %L, 'x', null, 'canvas')$q$, uid('ana'), c), 'invalid_scope');
  perform t_assert((select state = 'draft' from public.project_tasks where id = a), 'a refused brief changes nothing');
  b := public.app_task_propose(uid('ben'), c, 'Guest checkout 2', v_brief, 'canvas');
  perform t_assert((select state = 'dropped' from public.project_tasks where id = a), 'a newer brief replaces a waiting one');

  -- start
  perform t_fails(format($q$select public.app_task_check(%L, %L, '[{"ok":true},{"ok":true}]')$q$, uid('ana'), b), 'task_not_active');
  perform t_fails(format($q$select public.app_task_start(%L, %L, 'canvas')$q$, uid('cara'), b), 'not_found');
  perform t_fails(format($q$select public.app_task_start(%L, %L, 'canvas')$q$, uid('ana'), a), 'task_not_waiting');
  perform t_fails(format($q$select public.app_task_start(%L, gen_random_uuid(), 'canvas')$q$, uid('ana')), 'not_found');
  perform t_fails(format($q$select public.app_task_start(%L, %L, null)$q$, uid('ana'), b), 'invalid_scope');
  perform public.app_task_start(uid('ana'), b, 'code');
  perform t_assert((select state = 'active' and make_in = 'code' and started_by = uid('ana') and started_at is not null from public.project_tasks where id = b), 'started');
  perform t_fails(format($q$select public.app_task_start(%L, %L, 'canvas')$q$, uid('ben'), b), 'task_not_waiting');

  -- check: one result per line, the words stay, all ok means done
  perform t_fails(format($q$select public.app_task_check(%L, %L, '[{"ok":true}]')$q$, uid('ana'), b), 'invalid_scope');
  perform t_fails(format($q$select public.app_task_check(%L, %L, '{}')$q$, uid('ana'), b), 'invalid_scope');
  perform t_fails(format($q$select public.app_task_check(%L, %L, '[{"ok":true},{"ok":true}]')$q$, uid('cara'), b), 'not_found');
  perform t_assert(public.app_task_check(uid('ana'), b, '[{"ok":true,"t":"changed"},{"note":"needs text"}]') = 'active', 'not done yet');
  perform t_assert((select brief -> 'done' = '[{"t":"Cart exists","ok":true,"note":""},{"t":"Pay works","ok":false,"note":"needs text"}]' and brief ->> 'scope' = 'Cart' from public.project_tasks where id = b), 'results saved, words kept');

  -- notes: the last 20
  for i in 1..22 loop perform public.app_task_note(uid('ben'), b, 'note ' || i); end loop;
  perform t_assert((select jsonb_array_length(brief -> 'notes') = 20 and brief -> 'notes' ->> 0 = 'note 3' from public.project_tasks where id = b), 'last 20 notes');
  perform t_fails(format($q$select public.app_task_note(%L, %L, ' ')$q$, uid('ben'), b), 'invalid_scope');
  perform t_fails(format($q$select public.app_task_note(%L, %L, 'x')$q$, uid('cara'), b), 'not_found');

  -- the next task closes the one that runs, when it starts and not before
  d := public.app_task_propose(uid('ana'), c, 'Emails', v_brief, 'canvas');
  perform t_assert((select state = 'active' from public.project_tasks where id = b), 'still running');
  perform public.app_task_start(uid('ben'), d, 'canvas');
  perform t_assert((select state = 'closed' from public.project_tasks where id = b), 'closed by the next one');
  perform t_assert(public.app_task_check(uid('ana'), d, '[{"ok":true},{"ok":true}]') = 'done', 'all ok is done');
  perform t_fails(format($q$select public.app_task_close(%L, %L)$q$, uid('ana'), d), 'task_not_waiting');
  a := public.app_task_propose(uid('ana'), c, 'More', v_brief, 'canvas');
  perform t_fails(format($q$select public.app_task_close(%L, %L)$q$, uid('cara'), a), 'not_found');
  perform public.app_task_close(uid('ben'), a);
  perform t_assert((select state = 'closed' from public.project_tasks where id = a), 'a person can end it');

  -- RLS: people in the chat read, nobody else; no writes, no functions
  perform t_assert(t_count_as(uid('ben'), format('select 1 from public.project_tasks where chat_id = %L', c)) = 4, 'member reads');
  perform t_assert(t_count_as(uid('cara'), format('select 1 from public.project_tasks where chat_id = %L', c)) = 0, 'outsider reads nothing');
  perform t_fails_as(uid('ben'), format($q$update public.project_tasks set state = 'active' where id = %L$q$, a), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$insert into public.project_tasks (project_id, chat_id, title, brief, make_in) values (%L, %L, 'x', '{"done":[]}', 'code')$q$, p, c), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$delete from public.project_tasks where id = %L$q$, a), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_task_propose(%L, %L, 'x', '{"done":[]}', 'code')$q$, uid('ben'), c), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_task_start(%L, %L, 'code')$q$, uid('ben'), a), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_task_close(%L, %L)$q$, uid('ben'), a), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_task_check(%L, %L, '[]')$q$, uid('ben'), a), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_task_note(%L, %L, 'x')$q$, uid('ben'), a), 'permission denied');

  delete from public.projects where id = p;
  perform t_assert(not exists (select 1 from public.project_tasks where project_id = p), 'goes with the project');
end $$;
