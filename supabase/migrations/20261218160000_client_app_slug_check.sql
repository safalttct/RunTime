-- Allow antigravity, vscode_compatible, and future safe editor slugs on devices/activity_events.
-- Replaces the closed enum CHECK with a slug regex so a rebranded host does not require a
-- new migration just to enroll. Canonical values remain:
--   vscode, cursor, antigravity, vscode_compatible, visual_studio, android_studio, chrome_meet

alter table public.devices
  drop constraint if exists devices_client_app_check;

alter table public.devices
  add constraint devices_client_app_check
  check (
    client_app is null
    or client_app ~ '^[a-z0-9_]{1,32}$'
  );

alter table public.activity_events
  drop constraint if exists activity_events_client_app_check;

alter table public.activity_events
  add constraint activity_events_client_app_check
  check (
    client_app is null
    or client_app ~ '^[a-z0-9_]{1,32}$'
  );

comment on column public.devices.client_app is
  'Host IDE slug (vscode, cursor, antigravity, vscode_compatible, visual_studio, android_studio, chrome_meet, or future safe slug).';

comment on column public.activity_events.client_app is
  'Host IDE slug copied from the device at ingest time. Null on older rows.';
