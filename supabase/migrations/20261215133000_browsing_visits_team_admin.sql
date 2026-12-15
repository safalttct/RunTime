-- Team admins can read browsing visits the same way they read activity events.
-- Members keep the existing owner-only policy.

drop policy if exists browsing_visits_select_team_admin on public.browsing_visits;
create policy browsing_visits_select_team_admin
  on public.browsing_visits for select
  to authenticated
  using (public.is_team_admin(team_id));
