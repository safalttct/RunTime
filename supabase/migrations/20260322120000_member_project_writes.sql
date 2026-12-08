-- Projects and aliases: any team member can create/manage (not admin-only).
-- Admins continue to read team activity; realtime enabled for live dashboards.

drop policy if exists projects_insert_admin on public.projects;
drop policy if exists projects_update_admin on public.projects;
drop policy if exists projects_delete_admin on public.projects;

create policy projects_insert_member
  on public.projects for insert
  to authenticated
  with check (public.is_team_member(team_id));

create policy projects_update_member
  on public.projects for update
  to authenticated
  using (public.is_team_member(team_id))
  with check (public.is_team_member(team_id));

create policy projects_delete_member
  on public.projects for delete
  to authenticated
  using (public.is_team_member(team_id));

drop policy if exists aliases_insert_admin on public.project_aliases;
drop policy if exists aliases_update_admin on public.project_aliases;
drop policy if exists aliases_delete_admin on public.project_aliases;

create policy aliases_insert_member
  on public.project_aliases for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_member(p.team_id)
    )
  );

create policy aliases_update_member
  on public.project_aliases for update
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_member(p.team_id)
    )
  )
  with check (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_member(p.team_id)
    )
  );

create policy aliases_delete_member
  on public.project_aliases for delete
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_member(p.team_id)
    )
  );

-- Live admin/member dashboards: stream new activity rows.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'activity_events'
  ) then
    alter publication supabase_realtime add table public.activity_events;
  end if;
end $$;
