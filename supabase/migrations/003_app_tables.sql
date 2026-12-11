-- Namma Civic — app tables (Supabase Postgres store, Vercel migration).
--
-- HOW TO APPLY (manual, one-time, ~1 minute):
--   1. Open the Supabase dashboard for this project.
--   2. SQL Editor -> New query.
--   3. Paste this whole file and press Run.
--   4. Verify: the output should show "Success. No rows returned." and
--      Table Editor should list public.users, public.reports,
--      public.audit_log, public.invites, public.deletion_requests and
--      public.info_requests.
--   5. Verify the bucket: Storage should list a private bucket named
--      report-photos (this file creates it below; it can also be created
--      in Dashboard -> Storage -> New bucket, private).
--
-- DESIGN:
--   - Each table stores the whole record as jsonb `data` (the app's record
--     shape is unchanged from the local JSON store), plus `id` (text PK)
--     and `seq` (identity, preserves insertion order across instances).
--   - users additionally mirrors tokenVersion in a real integer column:
--     a password reset bumps it, which invalidates every earlier JWT
--     session token for that user (see server/session.js).
--   - The local JSON store holds no real accounts (test runs leave it
--     empty), so a fresh Vercel deploy starts empty. If the user's own
--     copy ever holds real rows, run scripts/migrate-json-to-supabase.js
--     once to copy them into these tables (it skips ids that already
--     exist); back up server/data/*.json first.
--
-- SECURITY NOTES (same pattern as 001_otp_challenges.sql):
--   - Row Level Security is ENABLED and NO policies are created. The anon
--     and authenticated roles cannot read or write these tables at all.
--     Only the service-role key (used server-side by the Express app) can
--     access them, because the service role bypasses RLS.
--   - The tables still need explicit grants: tables created in the SQL
--     Editor are owned by postgres and get no grants by default, so
--     without the grant lines below every access fails with
--     "permission denied for table ...".
--   - The report-photos bucket is PRIVATE (public = false). Photos are
--     served only through /api/files/:name, which checks owner-or-staff
--     auth. No public Storage URL is ever issued.

create table if not exists public.users (
  id text primary key,
  token_version integer not null default 0,
  data jsonb not null default '{}'::jsonb,
  seq bigint generated always as identity
);

create table if not exists public.reports (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  seq bigint generated always as identity
);

create table if not exists public.audit_log (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  seq bigint generated always as identity
);

create table if not exists public.invites (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  seq bigint generated always as identity
);

create table if not exists public.deletion_requests (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  seq bigint generated always as identity
);

create table if not exists public.info_requests (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  seq bigint generated always as identity
);

create index if not exists users_seq_idx on public.users (seq);
create index if not exists reports_seq_idx on public.reports (seq);
create index if not exists audit_log_seq_idx on public.audit_log (seq);
create index if not exists invites_seq_idx on public.invites (seq);
create index if not exists deletion_requests_seq_idx on public.deletion_requests (seq);
create index if not exists info_requests_seq_idx on public.info_requests (seq);

alter table public.users enable row level security;
alter table public.reports enable row level security;
alter table public.audit_log enable row level security;
alter table public.invites enable row level security;
alter table public.deletion_requests enable row level security;
alter table public.info_requests enable row level security;
-- Intentionally no policies: anon/authenticated are denied by default.

grant select, insert, update, delete on table public.users to service_role;
grant select, insert, update, delete on table public.reports to service_role;
grant select, insert, update, delete on table public.audit_log to service_role;
grant select, insert, update, delete on table public.invites to service_role;
grant select, insert, update, delete on table public.deletion_requests to service_role;
grant select, insert, update, delete on table public.info_requests to service_role;

-- Private photo bucket. Safe to re-run: on conflict does nothing.
insert into storage.buckets (id, name, public)
values ('report-photos', 'report-photos', false)
on conflict (id) do nothing;
