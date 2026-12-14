-- Zoom meeting provider on activity_events, device browsing flags, and member-only browsing visits.

alter table public.activity_events
  add column if not exists provider text;

alter table public.activity_events
  drop constraint if exists activity_events_provider_check;

alter table public.activity_events
  add constraint activity_events_provider_check
  check (provider is null or provider in ('google_meet', 'zoom'));

comment on column public.activity_events.provider is
  'Meeting provider for meet_* events. Null means Google Meet for older clients.';

alter table public.devices
  add column if not exists browsing_tracking_enabled boolean not null default false,
  add column if not exists browsing_enabled_at timestamptz;

comment on column public.devices.browsing_tracking_enabled is
  'True after the member explicitly enables browsing tracking on this device.';

create table if not exists public.browsing_visits (
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  device_id uuid not null references public.devices (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  domain text not null,
  sanitized_url text not null,
  page_title text not null default '',
  ended boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, id),
  constraint browsing_visits_range check (ended_at >= started_at),
  constraint browsing_visits_domain_len check (char_length(domain) between 1 and 253),
  constraint browsing_visits_url_len check (char_length(sanitized_url) between 1 and 2048),
  constraint browsing_visits_title_len check (char_length(page_title) <= 300)
);

create index if not exists browsing_visits_team_time_idx
  on public.browsing_visits (team_id, started_at, ended_at);

create index if not exists browsing_visits_owner_started_idx
  on public.browsing_visits (owner_user_id, started_at desc);

alter table public.browsing_visits enable row level security;

drop policy if exists browsing_visits_select_own on public.browsing_visits;
create policy browsing_visits_select_own
  on public.browsing_visits for select
  to authenticated
  using (owner_user_id = auth.uid());

grant select on public.browsing_visits to authenticated;
grant select, insert, update, delete on public.browsing_visits to service_role;

create or replace function public.purge_stale_work_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  events_deleted bigint := 0;
  adjustments_deleted bigint := 0;
  visits_deleted bigint := 0;
  batch_events bigint;
  batch_adjustments bigint;
  batch_visits bigint;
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

    delete from public.browsing_visits
    where team_id = team_rec.team_id
      and ended_at < cutoff;
    get diagnostics batch_visits = row_count;
    visits_deleted := visits_deleted + batch_visits;
  end loop;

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

  delete from public.browsing_visits bv
  where not exists (select 1 from public.team_settings s where s.team_id = bv.team_id)
    and bv.ended_at < default_cutoff;
  get diagnostics batch_visits = row_count;
  visits_deleted := visits_deleted + batch_visits;

  return jsonb_build_object(
    'activity_events_deleted', events_deleted,
    'time_adjustments_deleted', adjustments_deleted,
    'browsing_visits_deleted', visits_deleted
  );
end;
$$;

comment on function public.purge_stale_work_data() is
  'Deletes activity_events, time_adjustments, and browsing_visits older than each team''s work_retention_months (default 6).';
