-- Phase 2: IDE client identification (Visual Studio, Android Studio, VS Code, Cursor)
-- and cross-device idempotent event deduplication per owner.

alter table public.devices
  add column if not exists client_app text,
  add column if not exists client_version text;

alter table public.devices
  drop constraint if exists devices_client_app_check;

alter table public.devices
  add constraint devices_client_app_check
  check (
    client_app is null
    or client_app in ('vscode', 'cursor', 'visual_studio', 'android_studio', 'chrome_meet')
  );

alter table public.devices
  drop constraint if exists devices_client_version_len;

alter table public.devices
  add constraint devices_client_version_len
  check (client_version is null or char_length(client_version) <= 32);

alter table public.activity_events
  add column if not exists client_app text;

alter table public.activity_events
  drop constraint if exists activity_events_client_app_check;

alter table public.activity_events
  add constraint activity_events_client_app_check
  check (
    client_app is null
    or client_app in ('vscode', 'cursor', 'visual_studio', 'android_studio', 'chrome_meet')
  );

-- Deduplicate any legacy duplicate (owner_user_id, id) rows across re-paired devices
-- before enforcing owner-scoped event idempotency.
delete from public.activity_events a
using public.activity_events b
where a.owner_user_id = b.owner_user_id
  and a.id = b.id
  and a.ctid > b.ctid;

create unique index if not exists activity_events_owner_id_uniq
  on public.activity_events (owner_user_id, id);
