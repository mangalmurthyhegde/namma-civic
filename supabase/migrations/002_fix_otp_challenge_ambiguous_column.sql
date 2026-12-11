-- Namma Civic — FIX for create_otp_challenge (run once, ~10 seconds).
--
-- BUG: the original function failed on every call with
--   ERROR 42702: column reference "expires_at" is ambiguous
-- because the function RETURNS TABLE (id, expires_at) and its UPDATE
-- used a bare expires_at, which PL/pgSQL cannot tell apart from the
-- output variable. Result: no OTP challenge was ever created, so no
-- OTP email was ever sent (and nothing was logged — the app showed the
-- generic "email could not be sent" message).
--
-- FIX: qualify the column as otp_challenges.expires_at (one line).
-- This file re-creates the function with that fix. CREATE OR REPLACE
-- keeps the existing EXECUTE grants, so nothing else needs re-running.
--
-- HOW TO APPLY:
--   1. Supabase dashboard -> SQL Editor -> New query.
--   2. Paste this whole file and press Run.
--   3. Confirm: "Success. No rows returned."
--   4. Restart the app (Ctrl+C, npm start) and try creating an account.
--   5. Optional check: re-run the test call — it should now return a row:
--        select * from create_otp_challenge('test@example.com', 'login',
--          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
--          now() + interval '10 minutes');
--      Then clean up the test row:
--        delete from public.otp_challenges where email = 'test@example.com';

create or replace function public.create_otp_challenge(
  p_email text, p_purpose text, p_code_hash text, p_expires_at timestamptz
)
returns table (id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_last_created timestamptz;
  v_recent_count integer;
  v_id uuid;
begin
  if p_purpose not in ('login', 'register', 'reset') then
    raise exception 'INVALID_PURPOSE' using errcode = 'P0003';
  end if;

  select max(created_at) into v_last_created
    from public.otp_challenges
    where email = p_email and purpose = p_purpose;
  if v_last_created is not null and v_last_created > now() - interval '60 seconds' then
    raise exception 'OTP_COOLDOWN' using errcode = 'P0001';
  end if;

  select count(*) into v_recent_count
    from public.otp_challenges
    where email = p_email and purpose = p_purpose
      and created_at > now() - interval '1 hour';
  if v_recent_count >= 3 then
    raise exception 'OTP_LIMIT' using errcode = 'P0002';
  end if;

  update public.otp_challenges
    set consumed_at = now()
    where email = p_email and purpose = p_purpose
      and consumed_at is null and otp_challenges.expires_at > now();

  insert into public.otp_challenges (email, code_hash, purpose, expires_at)
    values (p_email, p_code_hash, p_purpose, p_expires_at)
    returning otp_challenges.id into v_id;

  return query select v_id, p_expires_at;
end;
$$;
