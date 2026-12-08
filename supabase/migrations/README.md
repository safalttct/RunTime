# Migrations

Versioned SQL for RunTime Postgres. Apply in filename order to hosted Supabase (or `supabase db push`) during an approved rollout — see `docs/rollout.md`.

| Migration | Phase | Contents |
| --- | --- | --- |
| `20260321120000_phase1_teams_auth_projects.sql` | 1 | teams, profiles, memberships, projects, aliases, RLS, `handle_new_user` auto-Member |
| `20260321130000_phase2_devices_ingest.sql` | 2 | devices, pairing codes, activity_events, time_adjustments, RLS |
| `20260321140000_captcha_nonces_signup.sql` | 1b | one-time captcha nonces for Edge Function signup |
| `20260323120000_work_retention_6_months.sql` | ops | purge activity/adjustments older than **6 months**; daily `pg_cron` when enabled |
| `20260323130000_team_settings.sql` | ops | `team_settings` admin controls + purge uses per-team retention |
| `20260323140000_projects_owner_scoped.sql` | 2b | `projects.owner_user_id`; member-only visibility; drop Alpha/Beta |

Admin bootstrap (not a migration): `supabase/docs/admin-bootstrap.sql`.
