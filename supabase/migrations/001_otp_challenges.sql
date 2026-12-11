-- Namma Civic — OTP challenges table + atomic RPCs (two-step email auth).
--
-- HOW TO APPLY (manual, one-time, ~1 minute):
--   1. Open the Supabase dashboard for this project.
--   2. SQL Editor -> New query.
--   3. Paste this whole file and press Run.
--   4. Verify: the output should show "Success. No rows returned." and
--      Table Editor should list public.otp_challenges.
--   5. Verify the functions exist: run
--        select proname from pg_proc where proname like '%otp_challenge%';
--      It must return create_otp_challenge and verify_otp_challenge.
--
-- SECURITY NOTES:
--   - Row Level Security is ENABLED and NO policies are created. That means
--     the anon and authenticated roles cannot read or write this table at
--     all. Only the service-role key (used server-side by the Express app)
--     can access it, because the service role bypasses RLS.
--   - The two RPC functions are SECURITY DEFINER so they run with the
--     table owner's rights, and EXECUTE is revoked from anon/authenticated
--     and granted only to service_role. Even if the function names were
--     discovered, a browser key cannot call them.
--   - Only HMAC hashes of OTP codes are stored (code_hash). The plaintext
--     code is never written to this table, never logged, and exists only in
--     the email sent to the user.
--   - Hash comparison inside verify_otp_challenge uses plain text equality
--     on the 64-character hex digest. Timing attacks are not practical here:
--     the code is 6 digits, attempts are capped at 5 per challenge, and the
--     challenge is consumed on exhaustion. The Node-side memory store used
--     in tests compares hashes in constant time (crypto.timingSafeEqual).

create table if not exists public.otp_challenges (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  code_hash text not null,
  purpose text not null check (purpose in ('login', 'register', 'reset')),
  attempts integer not null default 0 check (attempts >= 0),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists otp_challenges_email_purpose_created_idx
  on public.otp_challenges (email, purpose, created_at desc);

alter table public.otp_challenges enable row level security;
-- Intentionally no policies: anon/authenticated are denied by default.
-- The service role bypasses RLS, but it still needs table privileges:
-- tables created in the SQL Editor are owned by postgres and get no
-- grants by default, so without this line every direct access fails
-- with "permission denied for table otp_challenges".
grant select, insert, update, delete on table public.otp_challenges to service_role;

-- ---------------------------------------------------------------------------
-- create_otp_challenge: atomically (in one transaction)
--   1. enforces the 60-second resend cooldown for (email, purpose),
--   2. enforces the 3-sends-per-hour cap for (email, purpose),
--   3. invalidates any previous active challenge for (email, purpose),
--   4. inserts the new challenge and returns its id + expiry.
-- Raises OTP_COOLDOWN (P0001) or OTP_LIMIT (P0002) on violation.
-- ---------------------------------------------------------------------------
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
  -- NOTE: the column must be qualified as otp_challenges.expires_at here.
  -- The function RETURNS TABLE (id, expires_at), so a bare expires_at is
  -- ambiguous in PL/pgSQL (output variable vs table column) and the call
  -- fails with ERROR 42702. This was the live bug found 2026-12-04: every
  -- create_otp_challenge call failed, so no OTP email was ever sent.

  insert into public.otp_challenges (email, code_hash, purpose, expires_at)
    values (p_email, p_code_hash, p_purpose, p_expires_at)
    returning otp_challenges.id into v_id;

  return query select v_id, p_expires_at;
end;
$$;

-- ---------------------------------------------------------------------------
-- verify_otp_challenge: atomically (row lock, one transaction)
--   - unknown id or wrong purpose        -> 'not_found'
--   - already consumed                    -> 'already_consumed'
--   - past expiry                         -> 'expired' (and consumed)
--   - 5 attempts already used             -> 'too_many_attempts' (and consumed)
--   - hash matches                        -> 'ok' (and consumed)
--   - hash does not match                 -> 'incorrect' (attempts + 1;
--                                            consumed + 'too_many_attempts' on the 5th)
-- ---------------------------------------------------------------------------
create or replace function public.verify_otp_challenge(
  p_challenge_id uuid, p_purpose text, p_code_hash text
)
returns table (status text, attempts_left integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.otp_challenges%rowtype;
begin
  select * into v_row
    from public.otp_challenges
    where id = p_challenge_id
    for update;

  if not found or v_row.purpose <> p_purpose then
    return query select 'not_found'::text, 0;
    return;
  end if;

  if v_row.consumed_at is not null then
    return query select 'already_consumed'::text, 0;
    return;
  end if;

  if v_row.expires_at <= now() then
    update public.otp_challenges set consumed_at = now() where id = p_challenge_id;
    return query select 'expired'::text, 0;
    return;
  end if;

  if v_row.attempts >= 5 then
    update public.otp_challenges set consumed_at = now() where id = p_challenge_id;
    return query select 'too_many_attempts'::text, 0;
    return;
  end if;

  if v_row.code_hash = p_code_hash then
    update public.otp_challenges set consumed_at = now() where id = p_challenge_id;
    return query select 'ok'::text, 0;
    return;
  end if;

  update public.otp_challenges
    set attempts = v_row.attempts + 1
    where id = p_challenge_id;

  if v_row.attempts + 1 >= 5 then
    update public.otp_challenges set consumed_at = now() where id = p_challenge_id;
    return query select 'too_many_attempts'::text, 0;
    return;
  end if;

  return query select 'incorrect'::text, 5 - (v_row.attempts + 1);
  return;
end;
$$;

-- Only the trusted backend (service role) may execute these functions.
revoke execute on function public.create_otp_challenge(text, text, text, timestamptz) from anon, authenticated;
revoke execute on function public.verify_otp_challenge(uuid, text, text) from anon, authenticated;
grant execute on function public.create_otp_challenge(text, text, text, timestamptz) to service_role;
grant execute on function public.verify_otp_challenge(uuid, text, text) to service_role;
