-- Release 1 & 2: Weekly delivery notes per project and Manual Work Entries.
-- Purely additive and backward-compatible with all existing extension versions and portal queries.

-- ---------------------------------------------------------------------------
-- 1. Weekly project delivery notes (Friday Work Summary)
-- ---------------------------------------------------------------------------

create table if not exists public.weekly_project_notes (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  owner_user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  -- Monday YYYY-MM-DD in Asia/Kolkata for the summarized week.
  week_start date not null,
  note text not null default '',
  updated_at timestamptz not null default now(),
  constraint weekly_project_notes_len check (char_length(note) <= 280)
);

-- One note per (team, member, week, project), including nullable project_id for Unassigned.
create unique index if not exists weekly_project_notes_unique_idx
  on public.weekly_project_notes (
    team_id,
    owner_user_id,
    week_start,
    coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

create index if not exists weekly_project_notes_owner_week_idx
  on public.weekly_project_notes (owner_user_id, week_start desc);

alter table public.weekly_project_notes enable row level security;

create policy weekly_project_notes_select_own_or_admin
  on public.weekly_project_notes for select
  to authenticated
  using (
    owner_user_id = auth.uid()
    or public.is_team_admin(team_id)
  );

create policy weekly_project_notes_insert_own
  on public.weekly_project_notes for insert
  to authenticated
  with check (
    public.is_team_member(team_id)
    and owner_user_id = auth.uid()
    and (
      project_id is null
      or exists (
        select 1
        from public.projects p
        where p.id = project_id
          and p.team_id = team_id
          and p.owner_user_id = auth.uid()
      )
    )
  );

create policy weekly_project_notes_update_own
  on public.weekly_project_notes for update
  to authenticated
  using (owner_user_id = auth.uid())
  with check (
    public.is_team_member(team_id)
    and owner_user_id = auth.uid()
    and (
      project_id is null
      or exists (
        select 1
        from public.projects p
        where p.id = project_id
          and p.team_id = team_id
          and p.owner_user_id = auth.uid()
      )
    )
  );

create policy weekly_project_notes_delete_own
  on public.weekly_project_notes for delete
  to authenticated
  using (owner_user_id = auth.uid());

grant select, insert, update, delete on public.weekly_project_notes to authenticated;
grant select, insert, update, delete on public.weekly_project_notes to service_role;

-- ---------------------------------------------------------------------------
-- 2. Manual work entries (work outside the IDE)
-- ---------------------------------------------------------------------------

create table if not exists public.manual_work_entries (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  owner_user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete restrict,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint manual_work_entries_range check (ends_at > starts_at),
  constraint manual_work_entries_max_24h check (ends_at <= starts_at + interval '24 hours'),
  constraint manual_work_entries_note_len check (char_length(note) <= 280)
);

create index if not exists manual_work_entries_owner_starts_idx
  on public.manual_work_entries (owner_user_id, starts_at desc);

create index if not exists manual_work_entries_team_starts_idx
  on public.manual_work_entries (team_id, starts_at desc);

alter table public.manual_work_entries enable row level security;

create policy manual_work_entries_select_own_or_admin
  on public.manual_work_entries for select
  to authenticated
  using (
    owner_user_id = auth.uid()
    or public.is_team_admin(team_id)
  );

create policy manual_work_entries_insert_own
  on public.manual_work_entries for insert
  to authenticated
  with check (
    public.is_team_member(team_id)
    and owner_user_id = auth.uid()
    and exists (
      select 1
      from public.projects p
      where p.id = project_id
        and p.team_id = team_id
        and p.owner_user_id = auth.uid()
    )
  );

create policy manual_work_entries_update_own
  on public.manual_work_entries for update
  to authenticated
  using (owner_user_id = auth.uid())
  with check (
    public.is_team_member(team_id)
    and owner_user_id = auth.uid()
    and exists (
      select 1
      from public.projects p
      where p.id = project_id
        and p.team_id = team_id
        and p.owner_user_id = auth.uid()
    )
  );

create policy manual_work_entries_delete_own
  on public.manual_work_entries for delete
  to authenticated
  using (owner_user_id = auth.uid());

grant select, insert, update, delete on public.manual_work_entries to authenticated;
grant select, insert, update, delete on public.manual_work_entries to service_role;

comment on table public.weekly_project_notes is
  'Optional one-line weekly delivery notes per member and project (Monday-Sunday Asia/Kolkata).';
comment on table public.manual_work_entries is
  'Member-entered manual work intervals (deployment support, device testing, discussions).';
