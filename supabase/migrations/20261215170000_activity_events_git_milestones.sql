-- Allow zero-minute Git milestone event types in public.activity_events.
-- Without this, ingest accepts git_commit/git_push in application code but Postgres
-- rejects the upsert with a CHECK constraint violation (23514).

alter table public.activity_events
  drop constraint if exists activity_events_type_check;

alter table public.activity_events
  add constraint activity_events_type_check
  check (
    type in (
      'heartbeat',
      'context_start',
      'context_stop',
      'meet_join',
      'meet_checkpoint',
      'meet_leave',
      'git_commit',
      'git_push'
    )
  );
