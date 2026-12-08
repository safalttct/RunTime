-- Projects are owned by the creating user. Members only see/manage their own;
-- team admins see all. Removes staging Alpha/Beta fixtures.

-- Drop test projects first (aliases cascade; activity project_id set null).
delete from public.projects
where lower(name) in ('alpha', 'beta');

alter table public.projects
  add column if not exists owner_user_id uuid references auth.users (id) on delete cascade;

-- Prefer the member with the most activity on the project.
update public.projects p
set owner_user_id = sub.owner_user_id
from (
  select
    project_id,
    owner_user_id,
    row_number() over (partition by project_id order by count(*) desc) as rn
  from public.activity_events
  where project_id is not null
  group by project_id, owner_user_id
) sub
where p.id = sub.project_id
  and sub.rn = 1
  and p.owner_user_id is null;

-- Remaining orphans → a team admin (or any member) so the column can be NOT NULL.
update public.projects p
set owner_user_id = coalesce(
  (
    select tm.user_id
    from public.team_memberships tm
    where tm.team_id = p.team_id
      and tm.role = 'admin'
    order by tm.created_at
    limit 1
  ),
  (
    select tm.user_id
    from public.team_memberships tm
    where tm.team_id = p.team_id
    order by tm.created_at
    limit 1
  )
)
where p.owner_user_id is null;

alter table public.projects
  alter column owner_user_id set not null;

alter table public.projects
  alter column owner_user_id set default auth.uid();

create index if not exists projects_owner_user_id_idx
  on public.projects (owner_user_id);

create index if not exists projects_team_owner_name_idx
  on public.projects (team_id, owner_user_id, name);

-- Names are unique per owner within a team (not globally across the team).
alter table public.projects
  drop constraint if exists projects_team_id_name_key;

alter table public.projects
  drop constraint if exists projects_team_owner_name_key;

alter table public.projects
  add constraint projects_team_owner_name_key unique (team_id, owner_user_id, name);

-- ---------------------------------------------------------------------------
-- RLS: members own their rows; admins see/manage the whole team
-- ---------------------------------------------------------------------------

drop policy if exists projects_select_member on public.projects;
drop policy if exists projects_insert_member on public.projects;
drop policy if exists projects_update_member on public.projects;
drop policy if exists projects_delete_member on public.projects;
drop policy if exists projects_insert_admin on public.projects;
drop policy if exists projects_update_admin on public.projects;
drop policy if exists projects_delete_admin on public.projects;

create policy projects_select_own_or_admin
  on public.projects for select
  to authenticated
  using (
    owner_user_id = auth.uid()
    or public.is_team_admin(team_id)
  );

create policy projects_insert_own
  on public.projects for insert
  to authenticated
  with check (
    public.is_team_member(team_id)
    and owner_user_id = auth.uid()
  );

create policy projects_update_own_or_admin
  on public.projects for update
  to authenticated
  using (
    owner_user_id = auth.uid()
    or public.is_team_admin(team_id)
  )
  with check (
    (
      owner_user_id = auth.uid()
      and public.is_team_member(team_id)
    )
    or public.is_team_admin(team_id)
  );

create policy projects_delete_own_or_admin
  on public.projects for delete
  to authenticated
  using (
    owner_user_id = auth.uid()
    or public.is_team_admin(team_id)
  );

drop policy if exists aliases_select_member on public.project_aliases;
drop policy if exists aliases_insert_member on public.project_aliases;
drop policy if exists aliases_update_member on public.project_aliases;
drop policy if exists aliases_delete_member on public.project_aliases;
drop policy if exists aliases_insert_admin on public.project_aliases;
drop policy if exists aliases_update_admin on public.project_aliases;
drop policy if exists aliases_delete_admin on public.project_aliases;

create policy aliases_select_own_or_admin
  on public.project_aliases for select
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and (
          p.owner_user_id = auth.uid()
          or public.is_team_admin(p.team_id)
        )
    )
  );

create policy aliases_insert_own_or_admin
  on public.project_aliases for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and (
          p.owner_user_id = auth.uid()
          or public.is_team_admin(p.team_id)
        )
    )
  );

create policy aliases_update_own_or_admin
  on public.project_aliases for update
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and (
          p.owner_user_id = auth.uid()
          or public.is_team_admin(p.team_id)
        )
    )
  )
  with check (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and (
          p.owner_user_id = auth.uid()
          or public.is_team_admin(p.team_id)
        )
    )
  );

create policy aliases_delete_own_or_admin
  on public.project_aliases for delete
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and (
          p.owner_user_id = auth.uid()
          or public.is_team_admin(p.team_id)
        )
    )
  );

comment on column public.projects.owner_user_id is
  'Creating member; non-admins only see and manage their own projects.';
