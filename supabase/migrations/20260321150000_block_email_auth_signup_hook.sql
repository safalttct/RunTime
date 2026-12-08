-- Block Auth email/password self-signup while Allow new users stays on (OAuth).
-- Portal signup uses admin.createUser, which does not invoke this hook.

create or replace function public.hook_block_email_auth_signup(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  provider text;
begin
  provider := event->'user'->'app_metadata'->>'provider';
  if provider is null or provider = 'email' then
    return jsonb_build_object(
      'error',
      jsonb_build_object(
        'http_code', 403,
        'message', 'Email signup requires CAPTCHA. Use the portal sign-up form.'
      )
    );
  end if;
  return '{}'::jsonb;
end;
$$;

revoke all on function public.hook_block_email_auth_signup(jsonb) from public;
grant execute on function public.hook_block_email_auth_signup(jsonb) to supabase_auth_admin;
grant execute on function public.hook_block_email_auth_signup(jsonb) to postgres;
grant execute on function public.hook_block_email_auth_signup(jsonb) to service_role;
