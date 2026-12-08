-- Phase 1: teams, memberships, profiles, projects, aliases, RLS, auto-Member on signup.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create type public.team_role as enum ('admin', 'member');

create table public.team_memberships (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.team_role not null default 'member',
  created_at timestamptz not null default now(),
  unique (team_id, user_id),
  unique (user_id)
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (team_id, name)
);

create table public.project_aliases (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  alias text not null,
  created_at timestamptz not null default now(),
  unique (project_id, alias)
);

-- Seed the single default team used by open signup auto-assign.
insert into public.teams (slug, name)
values ('default', 'RunTime Team')
on conflict (slug) do nothing;

-- ---------------------------------------------------------------------------
-- Helper functions (security definer; avoid recursive RLS)
-- ---------------------------------------------------------------------------

create or replace function public.current_user_team_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select team_id
  from public.team_memberships
  where user_id = auth.uid()
  limit 1;
$$;

create or replace function public.current_user_role()
returns public.team_role
language sql
stable
security definer
set search_path = public
as $$
  select role
  from public.team_memberships
  where user_id = auth.uid()
  limit 1;
$$;

create or replace function public.is_team_admin(p_team_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.team_memberships
    where user_id = auth.uid()
      and team_id = p_team_id
      and role = 'admin'
  );
$$;

create or replace function public.is_team_member(p_team_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.team_memberships
    where user_id = auth.uid()
      and team_id = p_team_id
  );
$$;

revoke all on function public.current_user_team_id() from public;
revoke all on function public.current_user_role() from public;
revoke all on function public.is_team_admin(uuid) from public;
revoke all on function public.is_team_member(uuid) from public;
grant execute on function public.current_user_team_id() to authenticated;
grant execute on function public.current_user_role() to authenticated;
grant execute on function public.is_team_admin(uuid) to authenticated;
grant execute on function public.is_team_member(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- handle_new_user: profile + Member on default team
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  default_team_id uuid;
  display text;
begin
  display := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    split_part(new.email, '@', 1)
  );

  insert into public.profiles (user_id, display_name)
  values (new.id, display)
  on conflict (user_id) do nothing;

  select id into default_team_id
  from public.teams
  where slug = 'default'
  limit 1;

  if default_team_id is not null then
    insert into public.team_memberships (team_id, user_id, role)
    values (default_team_id, new.id, 'member')
    on conflict (user_id) do nothing;
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.teams enable row level security;
alter table public.profiles enable row level security;
alter table public.team_memberships enable row level security;
alter table public.projects enable row level security;
alter table public.project_aliases enable row level security;

-- Teams: members can read their team
create policy teams_select_member
  on public.teams for select
  to authenticated
  using (public.is_team_member(id));

-- Profiles: users read own; teammates can read each other within team
create policy profiles_select_own_or_teammate
  on public.profiles for select
  to authenticated
  using (
    user_id = auth.uid()
    or exists (
      select 1
      from public.team_memberships me
      join public.team_memberships them
        on them.team_id = me.team_id
      where me.user_id = auth.uid()
        and them.user_id = profiles.user_id
    )
  );

create policy profiles_update_own
  on public.profiles for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Memberships: read own team; no client role escalation (writes via service role / bootstrap SQL)
create policy memberships_select_team
  on public.team_memberships for select
  to authenticated
  using (public.is_team_member(team_id));

-- Projects: members read; admins write
create policy projects_select_member
  on public.projects for select
  to authenticated
  using (public.is_team_member(team_id));

create policy projects_insert_admin
  on public.projects for insert
  to authenticated
  with check (public.is_team_admin(team_id));

create policy projects_update_admin
  on public.projects for update
  to authenticated
  using (public.is_team_admin(team_id))
  with check (public.is_team_admin(team_id));

create policy projects_delete_admin
  on public.projects for delete
  to authenticated
  using (public.is_team_admin(team_id));

-- Aliases: members read; admins write (via project team)
create policy aliases_select_member
  on public.project_aliases for select
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_member(p.team_id)
    )
  );

create policy aliases_insert_admin
  on public.project_aliases for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_admin(p.team_id)
    )
  );

create policy aliases_update_admin
  on public.project_aliases for update
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_admin(p.team_id)
    )
  )
  with check (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_admin(p.team_id)
    )
  );

create policy aliases_delete_admin
  on public.project_aliases for delete
  to authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_aliases.project_id
        and public.is_team_admin(p.team_id)
    )
  );

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

grant select on public.teams to authenticated;
grant select, update on public.profiles to authenticated;
grant select on public.team_memberships to authenticated;
grant select, insert, update, delete on public.projects to authenticated;
grant select, insert, update, delete on public.project_aliases to authenticated;

grant select on public.teams to service_role;
grant select, insert, update, delete on public.profiles to service_role;
grant select, insert, update, delete on public.team_memberships to service_role;
grant select, insert, update, delete on public.projects to service_role;
grant select, insert, update, delete on public.project_aliases to service_role;
