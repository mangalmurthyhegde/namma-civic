# Namma Civic — Deploy to Vercel (Supabase path)

The code is Vercel-ready. Nothing below runs automatically — these are
the four manual steps, in order. Do them once; later deploys happen
automatically from GitHub.

## Step 1 — Create the database tables (Supabase, ~1 minute)

1. Open the Supabase dashboard for this project.
2. SQL Editor -> New query.
3. Paste the whole file `supabase/migrations/003_app_tables.sql` and press Run.
4. Verify: Table Editor should list `users`, `reports`, `audit_log`,
   `invites`, `deletion_requests`, `info_requests`; Storage should list a
   private bucket named `report-photos`.
   (The OTP table from `001_otp_challenges.sql` must already exist — it
   does, from the two-step auth setup.)

## Step 2 — Import the repo in Vercel

1. Open Vercel -> Add New -> Project -> Import the `namma-civic` GitHub repo.
2. Framework Preset: **Other**. No build command, no output directory.
   (The app is plain Node + Express; `api/index.js` exports it and
   `vercel.json` routes every request to it.)
3. Do NOT deploy yet — add the environment variables first (Step 3).

## Step 3 — Environment variables (Vercel dashboard only)

Project Settings -> Environment Variables. Set these for **Production**
(and Preview if you want preview deploys to work). Values come from your
own `.env` / `.env.local` files — type them into the dashboard, **never
paste them in chat**.

| Variable | Notes |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Anon key — server-side sign-in only |
| `SUPABASE_SECRET_KEY` | Service-role key — server-side only |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Gmail OAuth client |
| `GOOGLE_REFRESH_TOKEN` | Gmail send scope only |
| `GMAIL_SENDER_EMAIL` | Must match the token's Google account |
| `OTP_HASH_SECRET` | Long random hex |
| `SESSION_ENCRYPTION_SECRET` | Long random hex, different from above |
| `SESSION_SECRET` | Long random value — signs the JWT session tokens; must differ from the two above |
| `SUPABASE_STORAGE_BUCKET` | `report-photos` (optional — that is the default) |
| `CARTO_API_KEY` | Map tiles (optional; without it the map uses Esri) |
| `NODE_ENV` | `production` (enables `secure` cookies) |

If a value is missing, generate a fresh one with:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## Step 4 — Deploy and smoke-test

1. Press Deploy in Vercel.
2. On the live URL, check in this order:
   - Home page loads; map shows (CARTO or Esri tiles).
   - Register a new account -> OTP email arrives -> enter the code ->
     you reach the dashboard (My Reports).
   - Submit a report **with a photo** -> it appears on your dashboard.
   - Sign out, sign in again with the same account -> OTP -> dashboard.
   - `/api/health` returns `{"ok":true,"backend":"supabase-postgres"}`.
   - In the Supabase Table Editor, `users` and `reports` have rows.
3. If anything fails, check Vercel -> Deployments -> Functions logs first;
   the app logs only error codes, never secrets.

## Before the first real users

- **Google consent screen must be "In production"** (Google Cloud Console
  -> OAuth consent screen -> Publishing status). In Testing mode the Gmail
  refresh token expires after 7 days and OTP email stops working.
- **Data**: the deployed site starts empty. The local JSON store holds no
  real accounts, so there is normally nothing to migrate. If your own
  copy ever holds real rows, back up `server/data/*.json` first, then run
  `node scripts/migrate-json-to-supabase.js` once (it skips ids that
  already exist).
- **Staff**: the first super admin is created with `npm run bootstrap-admin`
  locally (it writes to the Supabase tables when Supabase is configured),
  or by promoting an existing account. Staff invites work the same as
  locally.
- **Rate limits** are per-instance on serverless (in-memory). That is
  acceptable for a college project; real abuse protection would need a
  shared store (see `docs/vercel-readiness.md` §7.4).
- **Rollback**: the local JSON build still works — run it with `npm start`
  and the app uses the JSON store whenever Supabase is not configured.

## What changed in the code (for reference)

- Sessions: stateless JWTs (`server/session.js`, HS256, 7-day expiry,
  `tokenVersion` checked on every request; password reset bumps it).
- Data: `server/store.js` is async and uses Supabase Postgres when
  `SUPABASE_URL` + `SUPABASE_SECRET_KEY` are set, JSON files otherwise.
- Photos: `server/storage.js` uploads to the private `report-photos`
  bucket; `/api/files/:name` streams from Storage with the same
  owner-or-staff check. EXIF stripping still happens server-side first.
- Serverless: `api/index.js` exports the Express app, `vercel.json`
  rewrites all requests to it, `app.set('trust proxy', 1)` is set.
- No other behaviour changed: same routes, same OTP flow, same staff
  roles, same EN/KN strings. Tests: 35 pass (13 app + 22 OTP).
