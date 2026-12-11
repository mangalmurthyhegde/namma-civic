# Namma Civic — Two-Step Email Authentication

Two-step sign-in: **Step 1** validates the email + password through Supabase
Auth; **Step 2** verifies a 6-digit code emailed through the Gmail API. No
application session (`nc_session`) is issued until both steps succeed.

## How it works

```
Browser ──POST /api/auth/login|register──> Express (server/app.js)
  │  1. Supabase Auth signInWithPassword / admin.createUser
  │     (publishable key for sign-in, secret key for admin work;
  │      Supabase tokens are discarded immediately, never sent to the browser)
  │  2. OTP challenge created in Supabase Postgres (otp_challenges)
  │     — only an HMAC-SHA256 hash of the code is stored (OTP_HASH_SECRET)
  │  3. Code emailed via Gmail API (googleapis, gmail.send scope only)
  │  4. Browser receives ONLY an opaque challenge id + an encrypted
  │     pending-2FA cookie (nc_pending, AES-256-GCM, SESSION_ENCRYPTION_SECRET)
  │  5. Browser POSTs the code to /api/auth/otp/verify
  │     — the challenge is atomically consumed (Postgres RPC, row lock)
  │  6. ONLY then: nc_session cookie is issued (7-day expiry, httpOnly,
  │     sameSite lax, secure in production)
```

- **Registration**: Supabase user is created with `email_confirm: true`
  (the supported Admin API mechanism — no confirmation email is sent by
  Supabase, and no Supabase-managed timestamp is edited directly). The app
  still requires its own Gmail OTP before the first session: the local
  `emailVerified` flag stays `false` until the code verifies.
- **Login**: password via Supabase Auth, then OTP. Users who never finished
  registration verify under purpose `register`; verified users under `login`.
- **Legacy accounts** (local scrypt hash, no Supabase user): the first login
  verifies the local hash, creates the Supabase user with the supplied
  password, then removes the local hash. Supabase becomes the single
  password authority.
- **Forgot password**: real OTP-based reset. `/api/auth/forgot` always
  returns the same response (no enumeration). The code is verified at
  `/api/auth/reset/verify`, then the new password is set at
  `/api/auth/reset`, which invalidates all existing sessions.
- **Staff invites/roles**: unchanged — the role is applied to the local
  profile at registration; staff routes still use server-side `requireStaff()`.

## OTP rules (all enforced)

- 6-digit code from `crypto.randomInt`; 10-minute expiry.
- Max 5 incorrect attempts per challenge (then the challenge is consumed).
- Max 3 OTP sends per email per hour; 60-second resend cooldown.
- A new OTP invalidates previous active challenges for that email + purpose.
- Codes are HMAC-SHA256 hashed (`OTP_HASH_SECRET`); plaintext is never
  stored or logged. Constant-time comparison on the Node side.
- Verification is atomic (Postgres `verify_otp_challenge` RPC with
  `SELECT ... FOR UPDATE`); replay returns `already_consumed`.
- Rate limits: 10 OTP requests / 15 min / IP (`OTP_RATE_LIMIT_MAX`),
  20 auth requests / 15 min / IP (`AUTH_RATE_LIMIT_MAX`), plus the
  per-email caps above.
- Generic responses: login failures are always "Email or password is
  incorrect."; forgot-password responses are identical for existing and
  missing accounts.
- The OTP step is bound to the browser that passed step 1 via the encrypted
  `nc_pending` cookie; the OTP endpoints also reject cross-origin requests
  (`sameOrigin` — a present `Origin` header must match this host).

## Setup (one-time)

### 1. Environment — `.env.local` (never commit, never share)

```
SUPABASE_URL=https://<your-project>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<anon key — server-side sign-in only>
SUPABASE_SECRET_KEY=<service-role key — server-side ONLY, never in the browser>
GOOGLE_CLIENT_ID=<Google Cloud OAuth client id>
GOOGLE_CLIENT_SECRET=<Google Cloud OAuth client secret>
GOOGLE_REFRESH_TOKEN=<refresh token with gmail.send scope>
GMAIL_SENDER_EMAIL=<the Gmail address the refresh token belongs to>
OTP_HASH_SECRET=<long random hex, e.g. node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
SESSION_ENCRYPTION_SECRET=<long random hex, different from OTP_HASH_SECRET>
```

`.gitignore` already covers `.env`, `.env.local` and `.env.*.local`. The
app loads `.env` first, then `.env.local` for values not already set;
real process environment variables always win. On Vercel these same names
go in the dashboard (see `docs/vercel-readiness.md`).

### 2. Supabase — run the migration (manual, ~1 minute)

The app cannot create tables itself. In the Supabase dashboard:

1. SQL Editor → New query.
2. Paste the whole file `supabase/migrations/001_otp_challenges.sql` and Run.
3. Confirm: `select proname from pg_proc where proname like '%otp_challenge%';`
   must return `create_otp_challenge` and `verify_otp_challenge`.

This creates the `otp_challenges` table (RLS enabled, **no policies** —
anon/authenticated roles cannot touch it; only the service-role backend
can) and the two atomic RPCs. Until it runs, the server logs a warning at
startup and the OTP endpoints return 503; everything else keeps working.

No other Supabase dashboard change is needed. In particular, do **not**
change the "Confirm email" setting: users are created through the Admin
API with `email_confirm: true`, so password sign-in works regardless of
that setting, while the app's own OTP still gates the session.

### 3. Google Cloud — Gmail API

- The OAuth client must have the Gmail API enabled and the refresh token
  must carry **only** the `https://www.googleapis.com/auth/gmail.send`
  scope (least privilege — the token cannot read mail).
- Check the OAuth consent screen publishing status: if it is **Testing**,
  refresh tokens expire after 7 days. Set it to **In production** for a
  lasting token (Google Cloud Console → APIs & Services → OAuth consent
  screen).
- If sending ever fails with `invalid_grant`, the refresh token was revoked
  or expired — generate a new one (see Rotation below) and update
  `GOOGLE_REFRESH_TOKEN` in `.env.local`.

## Operation

- **Sessions**: 7-day expiry, checked on every request; logout deletes the
  server-side session; a password reset deletes all of the user's sessions.
  Sessions still live in a server-side Map — see `docs/vercel-readiness.md`
  before any serverless hosting.
- **Email**: OTP emails come from `GMAIL_SENDER_EMAIL`, bilingual
  (English + Kannada), with the 6-digit code, a 10-minute expiry note, and a
  "never share this code" warning.
- **Logs**: the server never logs OTP codes, passwords, or tokens. Gmail
  failures are logged as a code + HTTP status only.
- **Bootstrap admin**: `npm run bootstrap-admin` still works. It creates
  the local super admin and (best effort) links a Supabase user; if the
  link fails, the first sign-in migrates the account automatically.

## Credential rotation

If any secret leaks (including the `.env` / `.env.local` files — never
share the project zip with them inside):

1. **Supabase secret key**: Supabase dashboard → Settings → API →
   regenerate the service-role key → update `SUPABASE_SECRET_KEY`.
   (The publishable key can stay.)
2. **Google refresh token**: Google Account → Security → Third-party
   access → remove the app's access → generate a new refresh token →
   update `GOOGLE_REFRESH_TOKEN`. (Also rotate `GOOGLE_CLIENT_SECRET` in
   Google Cloud Console → Credentials if it leaked.)
3. **OTP_HASH_SECRET / SESSION_ENCRYPTION_SECRET**: generate new random
   values → update `.env.local` → restart the server. Note: outstanding
   OTP challenges become unverifiable (users request a new code) and
   outstanding pending-2FA cookies stop decrypting (users sign in again).
   Existing sessions are unaffected.
4. **CARTO_API_KEY / SESSION_SECRET / admin password**: rotate in their
   own dashboards / `.env` as before.

## Tests

`npm test` runs `tests/app.test.js` (12 tests, existing features) and
`tests/otp.test.js` (21 tests: registration, login, OTP verify, wrong /
expired codes, 5-attempt lockout, resend cooldown, hourly cap, previous
OTP invalidation, replay, no session before OTP, no session after failed
OTP, enumeration protection, Gmail failure, Supabase failure, staff roles,
reporting, EN + KN messages, password reset, legacy migration).

The suite runs against test doubles (fake Supabase Auth with real scrypt
checks, in-memory OTP store, capturing mailer) so it stays offline and
deterministic. The real Supabase Auth and Gmail paths are verified by the
live end-to-end checks recorded in `VERIFICATION.md`.
