-- Let team admins see (and revoke) every device on their team.
-- Used by the admin Devices page to surface revoked / inactive extensions.

create policy devices_select_team_admin
  on public.devices for select
  to authenticated
  using (public.is_team_admin(team_id));

create policy devices_update_team_admin
  on public.devices for update
  to authenticated
  using (public.is_team_admin(team_id))
  with check (public.is_team_admin(team_id));

-- Speeds up "last activity per device" lookups on the admin devices page.
create index if not exists activity_events_device_occurred_at_idx
  on public.activity_events (device_id, occurred_at desc);
