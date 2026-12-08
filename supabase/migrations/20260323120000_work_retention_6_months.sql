-- Keep work history for 6 months (not 1 year) to limit Postgres growth.
-- Purges stale activity_events + time_adjustments. Schedule runs daily when pg_cron is enabled.

create or replace function public.purge_stale_work_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  cutoff timestamptz := timezone('utc', now()) - interval '6 months';
  events_deleted bigint;
  adjustments_deleted bigint;
begin
  delete from public.activity_events
  where occurred_at < cutoff;
  get diagnostics events_deleted = row_count;

  delete from public.time_adjustments
  where ends_at < cutoff;
  get diagnostics adjustments_deleted = row_count;

  return jsonb_build_object(
    'cutoff', cutoff,
    'activity_events_deleted', events_deleted,
    'time_adjustments_deleted', adjustments_deleted
  );
end;
$$;

comment on function public.purge_stale_work_data() is
  'Deletes activity_events and time_adjustments older than 6 months.';

revoke all on function public.purge_stale_work_data() from public;
grant execute on function public.purge_stale_work_data() to postgres;
grant execute on function public.purge_stale_work_data() to service_role;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron not installed; enable it in Supabase then re-run schedule or call purge_stale_work_data() manually.';
    return;
  end if;

  -- Prefer unschedule-by-name; ignore if the job was never created.
  begin
    perform cron.unschedule('runtime-purge-stale-work-data');
  exception
    when others then
      null;
  end;

  perform cron.schedule(
    'runtime-purge-stale-work-data',
    '20 3 * * *',
    $cron$select public.purge_stale_work_data();$cron$
  );
exception
  when others then
    raise notice 'pg_cron schedule skipped: %', sqlerrm;
end $$;
