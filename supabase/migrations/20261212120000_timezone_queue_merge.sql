-- Team report timezone, device offline-queue status, and project merge.

alter table public.team_settings
  add column if not exists report_time_zone text not null default 'Asia/Kolkata';

alter table public.team_settings
  drop constraint if exists team_settings_report_time_zone_format;

alter table public.team_settings
  add constraint team_settings_report_time_zone_format
  check (report_time_zone ~ '^[A-Za-z0-9_+/-]{1,64}$');

comment on column public.team_settings.report_time_zone is
  'IANA timezone for days, weeks, the editor status bar, and exports. Default Asia/Kolkata.';

alter table public.devices
  add column if not exists queue_depth integer,
  add column if not exists oldest_queued_at timestamptz,
  add column if not exists queue_auth_blocked boolean not null default false,
  add column if not exists queue_reported_at timestamptz;

alter table public.devices
  drop constraint if exists devices_queue_depth_nonnegative;

alter table public.devices
  add constraint devices_queue_depth_nonnegative
  check (queue_depth is null or queue_depth >= 0);

comment on column public.devices.queue_depth is
  'Events still on the device. Null until the client reports a queue.';
comment on column public.devices.oldest_queued_at is
  'occurred_at of the oldest event still waiting on the device.';
comment on column public.devices.queue_auth_blocked is
  'True when the client signed out (or lost its device token) while events were still queued.';
comment on column public.devices.queue_reported_at is
  'When the device last reported its offline queue.';

-- Move one project's history onto another, keep the source name as an alias, then archive the source.
create or replace function public.merge_projects(source_id uuid, target_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  src public.projects%rowtype;
  tgt public.projects%rowtype;
  note_row public.weekly_project_notes%rowtype;
begin
  if source_id = target_id then
    raise exception 'Choose two different projects.';
  end if;

  select * into src from public.projects where id = source_id;
  select * into tgt from public.projects where id = target_id;

  if src.id is null or tgt.id is null then
    raise exception 'Project not found.';
  end if;
  if src.team_id <> tgt.team_id or src.owner_user_id <> tgt.owner_user_id then
    raise exception 'Projects must belong to the same person.';
  end if;
  if src.owner_user_id <> auth.uid() and not public.is_team_admin(src.team_id) then
    raise exception 'Not allowed.';
  end if;
  if tgt.archived_at is not null then
    raise exception 'Merge into an active project.';
  end if;

  update public.activity_events
  set project_id = target_id
  where project_id = source_id;

  update public.time_adjustments
  set from_project_id = target_id
  where from_project_id = source_id;

  update public.time_adjustments
  set to_project_id = target_id
  where to_project_id = source_id;

  delete from public.time_adjustments
  where from_project_id is not null
    and from_project_id = to_project_id;

  update public.manual_work_entries
  set project_id = target_id
  where project_id = source_id;

  for note_row in
    select * from public.weekly_project_notes where project_id = source_id
  loop
    if exists (
      select 1
      from public.weekly_project_notes existing
      where existing.team_id = note_row.team_id
        and existing.owner_user_id = note_row.owner_user_id
        and existing.week_start = note_row.week_start
        and existing.project_id = target_id
    ) then
      update public.weekly_project_notes
      set note = left(btrim(note || ' ' || note_row.note), 280),
          updated_at = timezone('utc', now())
      where team_id = note_row.team_id
        and owner_user_id = note_row.owner_user_id
        and week_start = note_row.week_start
        and project_id = target_id
        and note_row.note <> '';
      delete from public.weekly_project_notes where id = note_row.id;
    else
      update public.weekly_project_notes
      set project_id = target_id
      where id = note_row.id;
    end if;
  end loop;

  insert into public.project_aliases (project_id, alias)
  select target_id, moved.alias
  from public.project_aliases moved
  where moved.project_id = source_id
    and not exists (
      select 1
      from public.project_aliases existing
      where existing.project_id = target_id
        and lower(existing.alias) = lower(moved.alias)
    );

  if lower(src.name) <> lower(tgt.name)
     and not exists (
       select 1
       from public.project_aliases existing
       where existing.project_id = target_id
         and lower(existing.alias) = lower(src.name)
     )
  then
    insert into public.project_aliases (project_id, alias)
    values (target_id, src.name);
  end if;

  delete from public.project_aliases where project_id = source_id;

  update public.projects
  set archived_at = timezone('utc', now())
  where id = source_id
    and archived_at is null;
end;
$$;

revoke all on function public.merge_projects(uuid, uuid) from public;
grant execute on function public.merge_projects(uuid, uuid) to authenticated;
grant execute on function public.merge_projects(uuid, uuid) to service_role;

comment on function public.merge_projects(uuid, uuid) is
  'Reassigns activity, adjustments, manual entries, and notes from source to target, keeps the source name as an alias, then archives the source.';
