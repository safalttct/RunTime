-- One-time captcha nonces consumed by the signup Edge Function.

create table public.captcha_nonces (
  nonce text primary key,
  expires_at timestamptz not null,
  used_at timestamptz not null default now()
);

create index captcha_nonces_expires_at_idx on public.captcha_nonces (expires_at);

alter table public.captcha_nonces enable row level security;
-- No authenticated policies: only service role (Edge Functions) may read/write.
grant select, insert, delete on public.captcha_nonces to service_role;

-- Harden membership: clients must never change roles (no insert/update/delete policies).
-- handle_new_user uses ON CONFLICT (user_id) DO NOTHING so Admin is never downgraded.

comment on table public.team_memberships is
  'Role changes only via service role / bootstrap SQL. Trigger assigns Member once; conflict preserves existing role.';
