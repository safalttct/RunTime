-- Phase 2: devices, pairing codes, activity ingest, time adjustments, RLS.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  source text not null check (source in ('editor', 'meet')),
  label text not null,
  token_hash text not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint devices_token_hash_len check (char_length(token_hash) = 64)
);

create unique index devices_token_hash_active_idx
  on public.devices (token_hash)
  where revoked_at is null;

create index devices_owner_user_id_idx on public.devices (owner_user_id);
create index devices_team_id_idx on public.devices (team_id);

create table public.device_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint device_pairing_codes_code_format check (code ~ '^[A-Z0-9]{6}$')
);

create index device_pairing_codes_user_id_idx on public.device_pairing_codes (user_id);
create index device_pairing_codes_expires_at_idx on public.device_pairing_codes (expires_at);

create table public.activity_events (
  id uuid not null,
  device_id uuid not null references public.devices (id) on delete cascade,
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  source text not null check (source in ('editor', 'meet')),
  type text not null check (
    type in (
      'heartbeat',
      'context_start',
      'context_stop',
      'meet_join',
      'meet_checkpoint',
      'meet_leave'
    )
  ),
  occurred_at timestamptz not null,
  project_id uuid references public.projects (id) on delete set null,
  language text,
  session_id text,
  primary key (device_id, id)
);

create index activity_events_owner_occurred_idx
  on public.activity_events (owner_user_id, occurred_at desc);

create index activity_events_team_occurred_idx
  on public.activity_events (team_id, occurred_at desc);

create table public.time_adjustments (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  from_project_id uuid references public.projects (id) on delete set null,
  to_project_id uuid not null references public.projects (id) on delete restrict,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint time_adjustments_range check (ends_at > starts_at)
);

create index time_adjustments_owner_starts_idx
  on public.time_adjustments (owner_user_id, starts_at);

create index time_adjustments_team_starts_idx
  on public.time_adjustments (team_id, starts_at);

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.devices enable row level security;
alter table public.device_pairing_codes enable row level security;
alter table public.activity_events enable row level security;
alter table public.time_adjustments enable row level security;

-- Devices: owners read/update their installations (token_hash not granted to clients).
create policy devices_select_own
  on public.devices for select
  to authenticated
  using (owner_user_id = auth.uid());

create policy devices_update_own
  on public.devices for update
  to authenticated
  using (owner_user_id = auth.uid())
  with check (owner_user_id = auth.uid());

-- Pairing codes: owners manage their codes.
create policy pairing_codes_select_own
  on public.device_pairing_codes for select
  to authenticated
  using (user_id = auth.uid());

create policy pairing_codes_insert_own
  on public.device_pairing_codes for insert
  to authenticated
  with check (user_id = auth.uid());

create policy pairing_codes_update_own
  on public.device_pairing_codes for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy pairing_codes_delete_own
  on public.device_pairing_codes for delete
  to authenticated
  using (user_id = auth.uid());

-- Activity: members read own rows; admins read team rows. No client writes.
create policy activity_events_select_own
  on public.activity_events for select
  to authenticated
  using (owner_user_id = auth.uid());

create policy activity_events_select_team_admin
  on public.activity_events for select
  to authenticated
  using (public.is_team_admin(team_id));

-- Time adjustments: members manage own corrections; admins read/write team rows.
create policy time_adjustments_select_own
  on public.time_adjustments for select
  to authenticated
  using (owner_user_id = auth.uid());

create policy time_adjustments_select_team_admin
  on public.time_adjustments for select
  to authenticated
  using (public.is_team_admin(team_id));

create policy time_adjustments_insert_own
  on public.time_adjustments for insert
  to authenticated
  with check (
    owner_user_id = auth.uid()
    and created_by = auth.uid()
    and public.is_team_member(team_id)
  );

create policy time_adjustments_insert_admin
  on public.time_adjustments for insert
  to authenticated
  with check (public.is_team_admin(team_id));

create policy time_adjustments_update_own
  on public.time_adjustments for update
  to authenticated
  using (owner_user_id = auth.uid())
  with check (owner_user_id = auth.uid());

create policy time_adjustments_update_admin
  on public.time_adjustments for update
  to authenticated
  using (public.is_team_admin(team_id))
  with check (public.is_team_admin(team_id));

create policy time_adjustments_delete_own
  on public.time_adjustments for delete
  to authenticated
  using (owner_user_id = auth.uid());

create policy time_adjustments_delete_admin
  on public.time_adjustments for delete
  to authenticated
  using (public.is_team_admin(team_id));


-- ---------------------------------------------------------------------------
-- Grants (token_hash excluded from dashboard role)
-- ---------------------------------------------------------------------------

grant select, update on public.devices to authenticated;
revoke all (token_hash) on public.devices from authenticated;

grant select, insert, update, delete on public.device_pairing_codes to authenticated;
grant select on public.activity_events to authenticated;
grant select, insert, update, delete on public.time_adjustments to authenticated;

grant select, insert, update, delete on public.devices to service_role;
grant select, insert, update, delete on public.device_pairing_codes to service_role;
grant select, insert, update, delete on public.activity_events to service_role;
grant select, insert, update, delete on public.time_adjustments to service_role;