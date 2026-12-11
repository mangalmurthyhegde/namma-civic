# Namma Civic — Vercel Readiness Report

**Status update (2026-12-11): the migration is IMPLEMENTED.** Options 1A
(JWT sessions), 2B (Supabase Postgres) and Supabase Storage were chosen
and built: `server/session.js`, the async Supabase adapter in
`server/store.js`, `server/storage.js`, `api/index.js` + `vercel.json`,
`supabase/migrations/003_app_tables.sql`, `scripts/migrate-json-to-supabase.js`.
See `docs/vercel-deploy.md` for the remaining manual steps (run 003 SQL,
import the repo in Vercel, set env vars, smoke-test). No deployment has
been done yet and no data has been migrated — the deployed site starts
empty. The notes below are kept as the design record; the "cannot deploy"
verdict no longer applies to the code.

## Verdict (original, pre-migration)

The app **cannot be deployed to Vercel as-is**. Three runtime assumptions
break on serverless: in-memory sessions, local JSON files, and a local
uploads directory. The fixes are known and mostly already designed; the
work is a persistence migration, not a rewrite.

## 1. Stateless or shared session management

**Today:** sessions live in a `Map` in the Node process (`server/app.js`),
with a 7-day expiry. On Vercel, each serverless invocation may run in a
fresh instance, so a session created by one invocation is invisible to the
next — users would be randomly signed out, and OTP-pending state would be
unreliable.

**Options (pick one before deploying):**

- **A. Stateless JWT sessions (recommended).** Replace the opaque token
  with a signed JWT (HS256, `SESSION_SECRET` — which finally gets a real
  use) carrying `{ userId, role, exp }`, verified on every request with no
  server state. Logout becomes "delete the cookie" only (no server-side
  revocation); password reset must then rely on short expiry plus a
  per-user `tokenVersion` checked against the database (increment it on
  reset to invalidate all earlier tokens). Simplest to run, no new store.
- **B. Shared session store.** Keep opaque tokens but persist them in
  Supabase Postgres (a `sessions` table) or Upstash Redis, looked up on
  every request. Preserves server-side logout/invalidation exactly as
  today, at the cost of a database round-trip per request and a new
  dependency.
- The encrypted `nc_pending` cookie (OTP step) is already stateless —
  it carries everything the OTP endpoints need — so it needs no change.

**Also:** set `app.set('trust proxy', 1)` so `secure` cookies and rate
limiters see the real client IP behind Vercel's proxy.

## 2. Persistent database migration

**Today:** `server/data/*.json` files (users, reports, auditLog, invites,
deletionRequests, infoRequests), read/written by `server/store.js`.
Vercel's filesystem is read-only except `/tmp`, which is per-instance and
wiped — data would be lost on every deploy and invisible across instances.

**Options:**

- **A. Finish the Firebase adapter (already designed).** `server/store.js`
  exposes the integration boundary (`firebaseConfigured()` / `mode()`),
  `docs/firebase-setup.md` documents the setup, and `firestore.rules` /
  `storage.rules` are written. Remaining work: implement the adapter
  (same `all/get/insert/update/remove/find` interface against Firestore),
  create the Firebase project, and migrate the JSON data once. Staff roles
  would move to Firebase Auth custom claims (the rules already expect
  `request.auth.token.role`).
- **B. Move app data to Supabase Postgres.** One database for everything
  (auth + OTP challenges + app data). Requires a schema + a store adapter
  with the same interface, and a one-time JSON → Postgres migration.
  Simpler operationally than running two backends, but it sidelines the
  Firebase work already done.

Either way: **do the migration as its own task with a backup of the JSON
files first**, and keep `store.js`'s interface so routes don't change.
The OTP challenge table already lives in Supabase Postgres and needs no
change.

## 3. Persistent upload storage

**Today:** photos go to local `uploads/` (multer memory storage → EXIF
strip → `fs.writeFileSync`), served from `/api/files/:name` and a static
`/uploads` fallback. On Vercel, uploaded files would vanish with the
instance.

**Options:**

- **Firebase Cloud Storage** (if option 2A): upload through the Admin SDK
  instead of the filesystem; `storage.rules` already denies direct client
  access. The EXIF strip stays server-side, before upload.
- **Supabase Storage** (if option 2B): same pattern, bucket with RLS.
- **Vercel Blob**: the smallest change for an Express-on-Vercel deploy
  (`@vercel/blob` SDK), but it adds a third storage system.

Whichever is chosen, the `/api/files/:name` route keeps its auth check —
files must never become public by URL guessing.

## 4. Serverless Express compatibility

**Today:** a long-running Express server (`node server/app.js`).

- **Vercel model:** export the Express `app` from `api/index.js`
  (`module.exports = app`) and let `@vercel/node` serve it as a serverless
  function; or keep the app on a long-running host (Railway/Render/a VPS)
  and skip Vercel for the backend entirely.
- **Cold starts:** the first request after idle pays the module load
  (notably `googleapis` + `firebase-admin` + `@supabase/supabase-js`).
  Keep the function warm enough, or accept ~1–2 s first loads.
- **Timeouts:** Vercel functions cap at 10 s (Hobby) / 60 s (Pro).
  Gmail + Supabase calls normally take < 2 s; the OTP and auth endpoints
  are fine, but any future bulk export must be paginated.
- **No background work:** there is none today (no cron, no queue) — keep
  it that way, or move it to Vercel Cron / a separate worker.
- **File writes at runtime:** the JSON store and `uploads/` must be gone
  before deploy (sections 2–3); the only remaining writes are logs.

## 5. Gmail API compatibility

**Compatible as-is.** The mailer is a plain HTTPS client (googleapis
OAuth2 + `gmail.users.messages.send`) with no local state except the
refresh token. On Vercel it works unchanged, provided:

- All four Gmail variables are set in the Vercel dashboard
  (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`,
  `GMAIL_SENDER_EMAIL`).
- The Google OAuth consent screen is **In production** (a Testing-mode
  refresh token expires after 7 days).
- The refresh token is long-lived and never committed; rotation is
  dashboard-only (see `docs/two-step-auth.md`).

## 6. Environment variable configuration (Vercel dashboard)

Set these in the project settings (Production + Preview as needed).
**Never** commit `.env` / `.env.local`, and never put the secret key in
any client-side or `NEXT_PUBLIC_` variable.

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
| `SESSION_SECRET` | Long random value — used for JWT signing if option 1A is chosen |
| `CARTO_API_KEY` | Map tiles (already supported) |
| `NODE_ENV` | `production` (enables `secure` cookies) |
| `PORT` | Not used by Vercel; harmless to leave unset |

## 7. Security and production checks (before first deploy)

1. **Secrets audit**: confirm no `.env` / `.env.local` is committed or
   inside any zip; rotate anything that was ever shared.
2. **HTTPS only**: `NODE_ENV=production` makes the session and pending
   cookies `secure`; HSTS is already set by helmet.
3. **CSP**: `connect-src` currently allows only map CDNs + Nominatim.
   The browser never calls Supabase or Gmail directly, so no CSP change
   is needed. If a future change calls Supabase from the browser, add its
   domain and use only the publishable key there.
4. **Rate limits**: the auth (20/15 min) and OTP (10/15 min) IP limits
   are in-memory per instance on serverless — they become per-instance
   rather than global. For a small college project this is acceptable;
   for real abuse protection, move them to a shared store (Upstash Redis
   or Supabase).
5. **CORS**: the app serves its own frontend; no CORS is configured and
   none should be added without a reason.
6. **Error handling**: verify the 503 paths (Supabase down, Gmail down)
   return generic messages and never leak tokens or stack traces.
7. **Data migration rehearsal**: run the JSON → Firestore/Postgres
   migration against a staging project first, with a rollback copy of the
   JSON files.
8. **Smoke test on the deployed URL**: register → OTP email → verify →
   report submit → staff login → map, in EN and KN, desktop and mobile.
9. **Supabase RLS**: re-check that `otp_challenges` has RLS on with no
   public policies, and that the service-role key is only in the Vercel
   dashboard.
10. **Google consent screen**: confirm "In production" (see section 5).

## Suggested order

1. Decide the session model (1A vs 1B) and the data store (2A vs 2B).
2. Implement the store/session migration locally; run the full test suite.
3. Migrate data (one-time, with backup) and uploads.
4. Deploy to Vercel preview; run the section 7 smoke test.
5. Promote to production; keep the local JSON build as the rollback.
