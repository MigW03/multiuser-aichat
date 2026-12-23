-- Tests for 0032: project context. Runs after test_mvp.sql, whose users and t_* helpers are still there.
do $$
declare
  p uuid; p2 uuid; f uuid := gen_random_uuid(); u uuid := gen_random_uuid(); l uuid := gen_random_uuid(); x uuid; r jsonb;
begin
  p := public.app_create_project(uid('ana'), 'Context project');
  p2 := public.app_create_project(uid('cara'), 'Other context project');
  insert into public.project_members (project_id, user_id, role) values (p, uid('ben'), 'member');

  -- any member adds; an outsider cannot
  perform public.app_context_add(uid('ben'), p, f, 'spec', 'rules.md', 'Payment', '# Rules');
  perform t_assert((select version = 1 and created_by = uid('ben') and not by_ai from public.project_context_files where id = f), 'spec added');
  perform t_assert((select body = '# Rules' from public.project_context_versions where file_id = f and version = 1), 'first version kept');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'spec', 'x.md', '', '')$q$, uid('cara'), p), 'not_found');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'spec', 'RULES.md', '', '')$q$, uid('ana'), p), 'context_exists');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'spec', 'rules.txt', '', '')$q$, uid('ana'), p), 'invalid_scope');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'spec', E'a\nb.md', '', '')$q$, uid('ana'), p), 'invalid_name');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'spec', 'long.md', '', repeat('a', 40001))$q$, uid('ana'), p), 'invalid_scope');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'other', 'x.md', '', '')$q$, uid('ana'), p), 'invalid_scope');

  -- uploads: the object must be the file's own; links: https only
  perform public.app_context_add(uid('ana'), p, u, 'file', 'research.pdf', '', 'text', null, 10, true, 'context/' || p || '/' || u);
  x := gen_random_uuid();
  perform t_fails(format($q$select public.app_context_add(%L, %L, %L, 'file', 'steal.pdf', '', '', null, 10, true, %L)$q$, uid('ana'), p, x, 'context/' || p2 || '/' || x), 'invalid_scope');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'file', 'none.pdf', '', '')$q$, uid('ana'), p), 'invalid_scope');
  perform public.app_context_add(uid('ana'), p, l, 'link', 'CHK-41', '', '', 'https://app.clickup.com/t/1');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'link', 'bad', '', '', 'javascript:alert(1)')$q$, uid('ana'), p), 'invalid_scope');
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'link', 'nolink', '', '')$q$, uid('ana'), p), 'invalid_scope');

  -- saving names the version it was made from; sources are not edited
  perform t_assert(public.app_context_save(uid('ana'), f, 1, '# Rules 2', 'Two', true) = 2, 'new version');
  perform t_assert((select version = 2 and by_ai and updated_by = uid('ana') and created_by = uid('ben') and summary = 'Two' from public.project_context_files where id = f), 'who changed it');
  perform t_fails(format($q$select public.app_context_save(%L, %L, 1, 'x', '')$q$, uid('ben'), f), 'context_stale');
  perform t_fails(format($q$select public.app_context_save(%L, %L, 2, 'x', '')$q$, uid('cara'), f), 'not_found');
  perform t_fails(format($q$select public.app_context_save(%L, %L, 1, 'x', '')$q$, uid('ana'), u), 'invalid_scope');
  for i in 2..104 loop perform public.app_context_save(uid('ana'), f, i, 'v' || i, ''); end loop;
  perform t_assert((select count(*) = 100 and min(version) = 6 from public.project_context_versions where file_id = f), 'the last 100 versions are kept');

  -- rename
  perform public.app_context_rename(uid('ben'), f, 'payment.md');
  perform t_fails(format($q$select public.app_context_rename(%L, %L, 'payment')$q$, uid('ben'), f), 'invalid_name');
  perform t_fails(format($q$select public.app_context_rename(%L, %L, 'payment.md')$q$, uid('ben'), u), 'context_exists');
  perform t_fails(format($q$select public.app_context_rename(%L, %L, 'x.md')$q$, uid('cara'), f), 'not_found');

  -- RLS: members read the list, outsiders do not, nobody reads the text or writes directly
  perform t_assert(t_count_as(uid('ben'), format('select 1 from public.project_context_files where project_id = %L', p)) = 3, 'member reads the list');
  perform t_assert(t_count_as(uid('cara'), format('select 1 from public.project_context_files where project_id = %L', p)) = 0, 'outsider reads nothing');
  perform t_fails_as(uid('ben'), 'select 1 from public.project_context_versions', 'permission denied');
  perform t_fails_as(uid('ben'), format($q$update public.project_context_files set name = 'h.md' where id = %L$q$, f), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$delete from public.project_context_files where id = %L$q$, f), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_context_save(%L, %L, 105, 'x', '')$q$, uid('ben'), f), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_context_rename(%L, %L, 'x.md')$q$, uid('ben'), f), 'permission denied');
  perform t_fails_as(uid('ben'), format($q$select public.app_context_delete(%L, %L)$q$, uid('ben'), f), 'permission denied');

  -- delete: any member; the name is free again; the object goes 30 days later
  perform t_fails(format($q$select public.app_context_delete(%L, %L)$q$, uid('cara'), u), 'not_found');
  r := public.app_context_delete(uid('ben'), u);
  perform t_assert(jsonb_array_length(r -> 'purged') = 0, 'kept for now');
  perform t_assert(t_count_as(uid('ben'), format('select 1 from public.project_context_files where id = %L and deleted_at is null', u)) = 0, 'a deleted file is gone from the list');
  perform t_assert(t_count_as(uid('ben'), format('select 1 from public.project_context_files where id = %L and deleted_at is not null', u)) = 1, 'members can see that it was deleted, so open apps are told');
  perform t_assert(t_count_as(uid('cara'), format('select 1 from public.project_context_files where id = %L', u)) = 0, 'someone outside the project sees nothing');
  perform t_fails(format($q$select public.app_context_delete(%L, %L)$q$, uid('ben'), u), 'not_found');
  x := gen_random_uuid();
  perform public.app_context_add(uid('ana'), p, x, 'file', 'research.pdf', '', '', null, 10, true, 'context/' || p || '/' || x);
  update public.project_context_files set deleted_at = now() - interval '31 days' where id = u;
  r := public.app_context_delete(uid('ben'), x);
  perform t_assert(r -> 'purged' = to_jsonb(array['context/' || p || '/' || u]), 'the old object is handed back for removal');

  -- a project holds 300, and they go with the project
  insert into public.project_context_files (id, project_id, kind, name) select gen_random_uuid(), p2, 'spec', 'n' || g || '.md' from generate_series(1, 300) g;
  perform t_fails(format($q$select public.app_context_add(%L, %L, gen_random_uuid(), 'spec', 'more.md', '', '')$q$, uid('cara'), p2), 'context_full');
  delete from public.projects where id = p2;
  perform t_assert(not exists (select 1 from public.project_context_files where project_id = p2), 'gone with the project');
end $$;
