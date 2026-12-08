-- Bootstrap the first Admin for the default team.
-- Replace YOUR_AUTH_USER_UUID with auth.users.id from the Supabase Auth dashboard
-- (or: select id, email from auth.users;).
-- Run in the SQL editor with a privileged role (service role / dashboard).

-- Example:
-- select id, email from auth.users where email = 'you@example.com';

insert into public.team_memberships (team_id, user_id, role)
select t.id, 'YOUR_AUTH_USER_UUID'::uuid, 'admin'::public.team_role
from public.teams t
where t.slug = 'default'
on conflict (user_id) do update
set role = excluded.role,
    team_id = excluded.team_id;
