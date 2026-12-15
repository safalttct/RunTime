-- Allow Microsoft Teams on the existing meeting provider column.
-- Null and older values stay valid. Google Meet and Zoom rows are unchanged.

alter table public.activity_events
  drop constraint if exists activity_events_provider_check;

alter table public.activity_events
  add constraint activity_events_provider_check
  check (provider is null or provider in ('google_meet', 'zoom', 'microsoft_teams'));

comment on column public.activity_events.provider is
  'Meeting provider for meet_* events. Null means Google Meet for older clients.';
