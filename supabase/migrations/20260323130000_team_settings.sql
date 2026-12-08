-- Per-team admin controls: session timeouts, device TTL, inactivity, work retention.

create table public.team_settings (
  team_id uuid primary key references public.teams (id) on delete cascade,
  portal_idle_timeout_minutes integer not null default 30
    check (portal_idle_timeout_minutes between 5 and 480),
  device_session_ttl_hours integer not null default 12
    check (device_session_ttl_hours between 1 and 168),
  device_inactive_hours integer not null default 48
    check (device_inactive_hours between 1 and 720),
  work_retention_months integer not null default 6
    check (work_retention_months between 1 and 24),
  pairing_code_ttl_minutes integer not null default 10
    check (pairing_code_ttl_minutes between 1 and 60),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.team_settings is
  'Admin-managed team policy: portal idle timeout, device session TTL, inactive threshold, work retention, pairing TTL.';

insert into public.team_settings (team_id)
select id from public.teams
on conflict (team_id) do nothing;

create or replace function public.ensure_team_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.team_settings (team_id)
  values (new.id)
  on conflict (team_id) do nothing;
  return new;
end;
$$;

drop trigger if exists teams_ensure_settings on public.teams;
create trigger teams_ensure_settings
  after insert on public.teams
  for each row
  execute function public.ensure_team_settings();

create or replace function public.touch_team_settings_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

drop trigger if exists team_settings_touch_updated_at on public.team_settings;
create trigger team_settings_touch_updated_at
  before update on public.team_settings
  for each row
  execute function public.touch_team_settings_updated_at();

alter table public.team_settings enable row level security;

create policy team_settings_select_member
  on public.team_settings for select
  to authenticated
  using (public.is_team_member(team_id));

create policy team_settings_update_admin
  on public.team_settings for update
  to authenticated
  using (public.is_team_admin(team_id))
  with check (public.is_team_admin(team_id));

grant select, update on public.team_settings to authenticated;
grant select, insert, update, delete on public.team_settings to service_role;

-- Purge uses each team's configured retention (default 6 months).
create or replace function public.purge_stale_work_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  events_deleted bigint := 0;
  adjustments_deleted bigint := 0;
  batch_events bigint;
  batch_adjustments bigint;
  team_rec record;
  cutoff timestamptz;
  default_cutoff timestamptz := timezone('utc', now()) - interval '6 months';
begin
  for team_rec in
    select t.id as team_id,
           coalesce(s.work_retention_months, 6) as months
    from public.teams t
    left join public.team_settings s on s.team_id = t.id
  loop
    cutoff := timezone('utc', now()) - make_interval(months => greatest(1, least(24, team_rec.months)));

    delete from public.activity_events
    where team_id = team_rec.team_id
      and occurred_at < cutoff;
    get diagnostics batch_events = row_count;
    events_deleted := events_deleted + batch_events;

    delete from public.time_adjustments
    where team_id = team_rec.team_id
      and ends_at < cutoff;
    get diagnostics batch_adjustments = row_count;
    adjustments_deleted := adjustments_deleted + batch_adjustments;
  end loop;

  -- Safety net if a team somehow has no settings row yet.
  delete from public.activity_events ae
  where not exists (select 1 from public.team_settings s where s.team_id = ae.team_id)
    and ae.occurred_at < default_cutoff;
  get diagnostics batch_events = row_count;
  events_deleted := events_deleted + batch_events;

  delete from public.time_adjustments ta
  where not exists (select 1 from public.team_settings s where s.team_id = ta.team_id)
    and ta.ends_at < default_cutoff;
  get diagnostics batch_adjustments = row_count;
  adjustments_deleted := adjustments_deleted + batch_adjustments;

  return jsonb_build_object(
    'activity_events_deleted', events_deleted,
    'time_adjustments_deleted', adjustments_deleted
  );
end;
$$;

comment on function public.purge_stale_work_data() is
  'Deletes activity_events and time_adjustments older than each team''s work_retention_months (default 6).';
