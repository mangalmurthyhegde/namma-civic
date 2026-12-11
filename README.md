# Namma Civic

Independent civic issue reporting & grievance platform for Bengaluru, Karnataka.
Residents report public-infrastructure problems, follow their complaints, and
authorised staff review, assign, update, and resolve them.

**Independent civic-tech project — not a government service.** Submitting a
report here does not file a complaint with any authority. Reports are reviewed
by the platform team and forwarded **manually** to the responsible authority
where applicable; the platform never implies an authority has accepted a
complaint unless that acceptance is recorded on the report.

## Stack

- Frontend: semantic HTML, modern CSS, vanilla JavaScript (no framework).
  Leaflet + OpenStreetMap for maps (provider swappable in `config/app.json`).
- Backend: Node.js + Express. All privileged logic and all database/storage
  access go through it. No secrets in frontend code.
- Auth / DB / files: Supabase Auth (passwords) + Gmail OTP (two-step email
  verification) + Supabase Postgres + Supabase Storage — **when
  configured**. Without Supabase credentials the app runs on a
  clearly-labelled **local JSON dev store** (`server/data/`, starts empty)
  and shows an honest status in `/api/health` and the staff Admin tab.
  Sessions are stateless JWTs (HS256, `SESSION_SECRET`); see
  `docs/vercel-deploy.md` for the production setup. The Firebase files
  (`docs/firebase-setup.md`, `firestore.rules`, `storage.rules`) are kept
  for reference only — no data ever goes to Firebase. Never fake a
  backend, never invent data.
- Email/SMS: provider-gated, off by default. Geocoding: Nominatim, single
  lookup only on explicit submit (no autocomplete/heavy use).

## Quick start

```bash
cd namma-civic
npm install
npm start            # http://localhost:3000
```

Copy `.env.example` to `.env` and set values as needed (names only in the
example file; never commit real values).

### Map tiles (CARTO, optional)

The map works with no key: it uses Esri World Street Map, then
openstreetmap.de, then OpenStreetMap. For CARTO's native dark tiles, get a
free key at https://carto.com/basemaps/apikey (5M tile requests/month,
non-commercial) and put it in `.env` as `CARTO_API_KEY=...` — never paste
it in chat or commit it. With a key set, both maps use CARTO first and
fall back to Esri if the key is wrong (a wrong key is detected by the
tile-size check and skipped, not shown as a watermark). The key reaches
the browser by design — Leaflet requests tiles client-side — so use a
basemaps-only key.

## First super admin (one-time, server-side only)

There is **no public staff sign-up**. Create the first super admin with:

```bash
BOOTSTRAP_ADMIN_EMAIL=admin@example.com \
BOOTSTRAP_ADMIN_PASSWORD='choose-a-strong-password' \
BOOTSTRAP_ADMIN_NAME='Admin Name' \
npm run bootstrap-admin
```

The script refuses to run if a super admin already exists. Sign in at
`/auth`, then open `/staff`. Other staff are invited by an admin from the
staff Admin tab (invite code + email; the role is applied server-side on
registration). Roles: `super_admin`, `department_admin`, `reviewer`
(case officer), `auditor` (read-only). Roles are stored and verified
server-side on every staff request.

## Routes

| Route | What it is |
|---|---|
| `/` | Landing page with the §7A video hero, live-count strip, How it works, categories, transparency |
| `/report` | Report form (sign-in required) |
| `/track` | Track by reference ID (sign-in required; owner or staff only) |
| `/map` | Public map — consented + staff-approved records only, generalised location (~150 m) |
| `/dashboard` | Citizen's own reports |
| `/profile` | Profile, consent info, account-deletion request |
| `/analytics` | Real-data analytics (empty until real reports exist) |
| `/staff` | Staff portal (not linked from public navigation) |
| `/about` `/privacy` `/terms` `/accessibility` `/help` | Static pages |
| `/api/health` `/api/public/stats` `/api/public/map` `/api/analytics` | Public read-only APIs (counts / generalised records only) |

## Data & schema (same shape in the JSON dev store and in Supabase Postgres)

Collections in `server/data/*.json` locally; in production the same records
live in Supabase Postgres tables (see `supabase/migrations/003_app_tables.sql`;
each row is stored as `{ id, data jsonb, seq }`, and `users` additionally
mirrors `tokenVersion` in a real integer column for JWT invalidation):

- `users` — `{ id, name, email, phone, passwordHash (scrypt salted hash), role|null, consentGivenAt, createdAt }`
- `reports` — `{ id, ref (NC-YYYY-XXXXXX, non-sequential, issued only after a successful write), userId, category, title, description, address, lat, lng, contactPreference, consentContact, consentMap, mapApproved, status, statusReason, photoPath, timeline[], internalNotes[], escalated, escalationDue, duplicateOf, publicSummary, source, createdAt, updatedAt, resolvedAt }`
- `auditLog` — `{ id, at, actorId, actorRole, action, reportId, detail }` (no unnecessary personal data)
- `invites` — `{ id, email, role, code, used, createdBy, createdAt }`
- `deletionRequests` — `{ id, userId, email, at, status }`
- `infoRequests` — `{ id, reportId, question, at, by, status }`

Status flow: `submitted → under_review → assigned → in_progress → resolved`,
plus `rejected`, `duplicate`, `more_info`, `closed` (reason required).
Categories live in `config/categories.json` (admin-configurable).
Locality / ward / zone / department / authority lists live in
`config/app.json` and are **empty by design** — do not invent ward names or
official contacts; unavailable data is labelled "unavailable".

Security rules: `firestore.rules` and `storage.rules` were written for a
Firebase setup that was never built (`docs/firebase-setup.md`); they are
kept for reference only. In production, Supabase Row Level Security is
enabled on every app table with NO public policies (service-role key only),
and the `report-photos` Storage bucket is private — photos are served only
through the access-controlled `/api/files/:name` route.

## Photos & EXIF

Uploads: JPEG/PNG/WebP only, ≤ 5 MB, MIME verified by content (magic bytes),
not just extension. EXIF/GPS metadata is stripped server-side before storage:
`sharp` re-encode when installed, otherwise a pure-Node fallback that removes
JPEG APP1 (EXIF) segments and PNG textual chunks. Verified by
`tests/app.test.js`. Files are served only via `/api/files/:name` to the
owner or authorised staff.

## Privacy & operations

- Public map shows only reports where the reporter consented **and** staff
  approved; location is generalised by ~150 m (configurable), category and
  status only. No names, contact details, exact addresses, or photos.
- Internal staff notes are **never** returned by citizen-facing APIs
  (tested).
- **Who reviews complaints:** authorised staff in `/staff`. If nobody reviews
  a report, it stays in the queue with its original status and timestamp —
  nothing is auto-resolved. Escalation is a manual staff action.
- **How reports reach authorities:** staff manually forward them. That
  process is labelled honestly in the UI and in About/Help.
- **Retention/deletion:** retention rules are configuration (see
  `config/app.json`). Deletion requests are recorded (`/profile`) and handled
  by the super admin; audit-log entries are retained without unnecessary
  personal data. Privacy notice references India's Digital Personal Data
  Protection Act, 2023 and recommends legal review before launch. This is not
  legal advice. Service is intended for users 18+.
- **Emergencies:** the report page carries a "Not for emergencies" notice.
  No helpline numbers are listed because none have been verified.

## Limitations / what needs third-party keys or official participation

- **Firebase project + service-account key** — not used. The Firebase files
  are reference-only; production uses Supabase (see `docs/vercel-deploy.md`).
- **Email/SMS provider** — confirmations and password reset are off by
  default; `/api/auth/forgot` returns a generic message until a provider is
  configured. No provider keys are in this repo.
- **Hero video** — the development URL in `config/app.json` is a hotlinked
  CDN link from the spec, **unverified, rights not confirmed**. Before launch,
  confirm the right to use the video and host a copy in `public/assets/`.
  The poster fallback (`public/assets/hero-poster.webp`, generated locally)
  is always used when the video fails, on `prefers-reduced-motion`, or with
  Save-Data on.
- **Display fonts** — Inter (Google Fonts) and BubbledotICG-FinePos
  (OnlineWebFonts) load from their CDNs. `public/fonts/GeistPixel-Circle.woff2`
  (fallback display font) is included, SIL OFL 1.1 licensed, from Vercel's
  geist-font release v1.9.2; licence in `public/fonts/OFL.txt`.
- **Geocoding** — public Nominatim only; single lookups, no autocomplete.
  Swap provider in `config/app.json` for production.
- **No government integration** — no BBMP/GBA/Traffic Police/BWSSB/BESCOM
  integration exists. Nothing in the UI claims one.

## Tests

```bash
npm test   # Node test runner, 8 tests: auth, submission, ownership, role checks,
           # internal-note isolation, EXIF strip, empty map, honest analytics
```

Test fixtures exist only inside `tests/` and are deleted in teardown; the
dev store starts and ends empty. See `VERIFICATION.md` for the §13
acceptance checklist with honest Verified / Not verified / Not implemented
marks.

## Deployment notes

- Set `NODE_ENV=production`, a long random `SESSION_SECRET`, and serve behind
  HTTPS (e.g. a reverse proxy). For Vercel hosting, follow
  `docs/vercel-deploy.md` — the app runs on Supabase Postgres + Supabase
  Storage in production (the local JSON store is a dev boundary, not a
  production database).
- `npm install --legacy-peer-deps` is not needed here (no peer conflicts).
- Do not commit `node_modules/`, `.env`, or `server/data/*.json` (see
  `.gitignore`).
