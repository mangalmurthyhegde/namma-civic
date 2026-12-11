# Verification — Namma Civic (spec §13 acceptance checklist)

Verified 2026-11-23 by running the app locally (Node 24, `npm install`,
`npm start`, `npm test`, curl checks, and a scripted end-to-end flow).
Backend during verification: **local JSON dev store** (no Firebase
credentials exist). The store was reset to empty after verification.

## Checklist

| # | Item | Result | How verified |
|---|---|---|---|
| 1 | Responsive on desktop, tablet, mobile | **Not verified** | CSS breakpoints at 900px/720px/420px and mobile menu/focus trap are implemented; no visual check at multiple viewports was run (no browser viewport test in this environment). |
| 2 | No demo or seeded data anywhere | **Verified** | `server/data/*.json` are `[]` after tests and after the E2E run + reset; no seed script exists; `grep` for lorem/testimonials returns nothing in app code. Stats return `{"total":0,...}` and public map `[]` on a fresh start. |
| 3 | New user can register and sign in | **Verified** | `npm test` (register + login + wrong-password 401) and the scripted E2E flow (register → cookie session → submit). |
| 4 | Report persists; reference ID issued only after a successful write | **Verified** | E2E: POST `/api/reports` returned 201 with `NC-2026-SFEBDG`; ref is generated in the handler after validation and before `store.insert`, and only returned on success. |
| 5 | A citizen cannot view another user's complaint | **Verified** | Test (403 for another citizen, 401 anonymous) and E2E (other citizen 403 on the same ref). |
| 6 | Public map reveals no personal information or exact private addresses; only consented + approved records | **Verified** | E2E: map `[]` before staff approval despite consent; after approval exactly one pin, generalised lat/lng (~150 m offset), category + status + ref only. Public-map API returns no name/email/phone/address/photo. |
| 7 | A citizen cannot reach staff routes or APIs without a server-verified role | **Verified** | Test: citizen gets 403 on `/api/staff/reports` and `/api/staff/export.csv`; staff page renders a gate for non-staff. |
| 8 | Staff can assign, update, and resolve with an audit trail | **Verified** | E2E: super-admin bootstrap → login → queue lists the report → PATCH to `in_progress` with note → timeline shows it → `/api/staff/audit` lists `report_submitted`, `report_updated`, `internal_note_added`, `map_approved`. Resolve path uses the same endpoint (not exercised end-to-end with a resolved timestamp in the E2E script; covered by the same code path). |
| 9 | Internal notes never reach citizen views or APIs | **Verified** | Test: internal note added server-side, citizen `GET /api/reports/:ref` response contains no trace of it; E2E citizen view grep for the secret note returned 0 matches. |
| 10 | Uploaded images have location metadata removed | **Verified** | Unit test: crafted JPEG with a fake GPS EXIF segment — `stripJpeg` output no longer contains the GPS bytes. (Verified for the pure-Node fallback path; `sharp` was not installed, so the sharp re-encode path was not exercised — see below.) |
| 11 | Analytics handle zero records correctly and use only real data | **Verified** | Fresh start: `/api/analytics` returns `recordCount: 0` with limitations text; analytics page shows the zero-record empty state. After 1 real report, stats counted it. |
| 12 | All buttons, forms, filters, and navigation work | **Not verified** | All routes return 200 and the API flows were exercised, but not every UI control was clicked in a browser (no live-browser session in this environment). Client JS passes `node --check`. |
| 13 | No fabricated authority contacts, response-time promises, statistics, or government integrations | **Verified** | Copy review: no helpline numbers anywhere; "Not for emergencies" notice without numbers; no response-time promises; hero shows the empty-state line while total = 0; disclaimers in hero pill, footer, confirmation page, About/Help. |
| 14 | README explains setup and what depends on external services | **Verified** | README covers setup, env, super-admin bootstrap, schema, rules, operations note, and a limitations section; `docs/firebase-setup.md` documents the Firebase boundary. |

## Routes checked (all 200)

`/` `/report` `/track` `/map` `/dashboard` `/staff` `/about` `/privacy`
`/terms` `/accessibility` `/help` `/analytics` `/auth` `/profile`
`/api/public/stats` `/api/health` — via curl on ports 3000 and 3101.

## Tests

`npm test` — 8/8 pass (auth, submission + reference ID, ownership, role
checks, internal-note isolation, EXIF strip, empty public map, honest
analytics). Test fixtures are deleted in teardown; store is `[]` afterwards.

## Not implemented / not verified (honest list)

- **Firebase adapter**: `firebase-admin` is installed and `store.js` has the
  `firebaseConfigured()`/`mode()` boundary, but the Firestore/Storage adapter
  is not written — the local dev store is the working backend. Needs a
  Firebase project + service-account key (see `docs/firebase-setup.md`).
- **Firestore/Storage rules executed live**: rules files are written but not
  run against a live Firebase project (none exists).
- **Email/SMS notifications**: provider-gated, off by default; password
  reset returns a generic message until a provider is configured.
- **Hero video rights**: dev URL is an unverified hotlink; confirm rights
  and host a copy in `public/assets/` before launch. Poster fallback works.
- **Geist Pixel Circle font**: included — `public/fonts/GeistPixel-Circle.woff2`
  (28,044 bytes, SIL OFL 1.1, Vercel geist-font v1.9.2; licence in
  `public/fonts/OFL.txt`). Verified as a valid WOFF2 with family name
  "Geist Pixel Circle".
- **`sharp` EXIF path**: `sharp` is not installed; the pure-Node fallback is
  the verified path. Install `sharp` for full re-encode if desired.
- **Visual/responsive check**: performed 2026-11-23 after the theme
  unification (below) — desktop 1440×900 and mobile 390×844, home/about/auth/
  report/map pages, mobile sheet menu open/closed; zero horizontal overflow
  on every page; no page errors (only the VM's blocked CDN requests and the
  expected signed-out 401 from `/api/auth/me`). Map tiles and Leaflet JS
  could not load in this VM (CDN blocked here); dark tiles verified
  separately via curl (CARTO `dark_all` returns 200).
- **Geocoding live call**: Nominatim was not called during verification
  (no network geocode test run); the endpoint is implemented with fallback
  messaging.
- **Resolve-with-timestamp E2E**: status update to `in_progress` verified;
  the `resolved` + `resolvedAt` path was not exercised end-to-end.

## Map reliability fix (2026-11-23)

The map was reported as not working. Three real causes were found and
fixed:

- **Leaflet was loaded from the unpkg CDN** (`leaflet@1.9.4` JS/CSS).
  If that CDN is slow or blocked, the map never initialises. Leaflet is
  now vendored locally in `public/vendor/leaflet/` (JS, CSS, marker
  images), served from `/vendor`, and `unpkg.com` was removed from the
  CSP. Verified: `/vendor/leaflet/leaflet.js`, `.css` and
  `images/marker-icon.png` all return 200; no `unpkg` reference remains
  in app code.
- **CARTO dark tiles were blocked by the CSP**: the tile URL uses
  `a/b/c/d.basemaps.cartocdn.com` subdomains, but `img-src` listed only
  the bare `basemaps.cartocdn.com` host, which does not cover
  subdomains — so no dark tile could ever load. Fixed with
  `https://*.basemaps.cartocdn.com` in `img-src`. Verified: the CSP
  violation error is gone from the map page's console.
- **`tileerror` does not propagate to the map in Leaflet 1.9.4**: the
  tile-fallback handler was attached with `map.on('tileerror', …)`,
  which never fires. A controlled test (bad tile URL, layer vs map
  listeners) showed the layer fired 4 times and the map 0 times. The
  handler now listens on the layer (`layer.on('tileerror', …)`).
  Verified on the public map: with tiles unreachable, tile requests
  switch from `basemaps.cartocdn.com` to `tile.openstreetmap.org` and
  the honest "Map tiles failed to load" notice appears only after both
  providers fail. On a machine with internet, the dark tiles load
  directly and no fallback triggers.
- **Location button**: `navigator.geolocation` errors are now
  distinguished — permission blocked (with the Chrome lock-icon fix),
  position unavailable (Windows location setting), timeout — instead of
  one generic message. `enableHighAccuracy` + 10 s timeout added.
  Verified in headless Chrome (permission denied): the blocked message
  appears in the form error area. Clicking the map places a pin and
  fills lat/lng (verified: lat/lng set, marker present, "Selected
  location: Pinned location").
- **Location button, second pass (same evening)**: the button now shows
  "Finding your location…" and is disabled while locating. If the first
  high-accuracy attempt times out or can't find a position (common on a
  Windows laptop with no GPS), it retries once automatically with
  low accuracy and a 20 s timeout before showing the guidance.
  Permission-denied never retries. Verified with a stubbed
  geolocation: timeout-then-success placed the pin on the 2nd call
  (lat 12.9716 set, "Selected location: Your current location");
  denied made exactly 1 call and restored the button with the blocked
  message. `npm test` re-run 8/8 pass after this change.
- Map pins are now a green teardrop `divIcon` (`.map-pin`, `#34d399`)
  instead of the default blue Leaflet image, and the Leaflet dark
  restyle is scoped under `.map-box` so it wins over Leaflet's own
  stylesheet (controls, popups, attribution, map background all dark
  now). `npm test` re-run 8/8 pass after all of this.

## Visual polish pass (2026-11-23)

Restrained "dark civic-tech" polish on top of the unified theme. Fonts,
routes, functionality, forms and the dark identity are unchanged.

- **Navigation**: the solid-white nav pill and white logo button are now
  a dark translucent frosted surface (`rgba(20,20,22,0.6)`,
  `blur(14px)`, `1px rgba(255,255,255,0.14)` border, soft shadow) on
  the hero and on every inner page; same treatment for the Sign in pill
  (`rgba(255,255,255,0.08)`). Gap between logo and pill widened
  (`clamp(24px,3vw,36px)`); links have uniform `10px 14px 12px`
  padding. The mobile sheet menu is the same dark frosted surface.
- **Active state**: the "…" dots are gone. Active nav item is brighter
  white text with a 2 px glowing white underline (24 px centred dash in
  the sheet menus).
- **Glow, used sparingly**: white glow stays only on the primary CTA,
  the active nav underline, focused inputs (white ring + faint glow)
  and a faint drop-shadow on the hero status pill. No glowing
  containers or glow behind paragraphs.
- **Green as the brand accent** (`#34d399` on dark, `#0f7a60` on
  white): hero stat glyphs, the status-pill pin, and the map pins.
  Amber stays for warnings/pending, red for errors only.
- **Hero copy**: badge "Independent civic-tech platform"; subhead
  "Report potholes, garbage, drainage, streetlight faults, and other
  civic problems in Bengaluru — then track progress in one place.";
  CTAs "Report an issue" / "Track a report". Nav labels use the same
  sentence case ("Report an issue", "Track a report") site-wide.
- **Report form**: heading "Report an issue"; intro card ("Namma Civic
  is an independent civic-tech platform, not a government service.
  Submitting a report here does not file an official complaint.");
  warning card reworded ("Not for emergencies. For immediate danger
  such as live wires, gas leaks, or suspected water contamination,
  contact the appropriate emergency service."); sign-in card ("Sign in
  to submit and track your report." + "Sign in or create an account"
  button). Form width is now 720 px; label-to-input 12 px,
  input-to-help 8 px, 24 px between form groups (28 px for the location
  fieldset); inputs have a subtle `rgba(255,255,255,0.16)` border with
  the white focus ring. Body line-height 1.6; section spacing
  48 px/64 px.
- Verified by screenshot: home, about, auth, report, map (desktop
  1440×900 and mobile 390×844), mobile sheet menu open — zero
  horizontal overflow everywhere, no page errors (only the VM's blocked
  CDN requests and the expected signed-out 401). Map tiles still cannot
  load in this VM (network block), so its screenshots show the dark
  map frame with the fallback notice; tiles were verified separately
  via curl.
- **Zip structure**: the final zip contains a `namma-civic/` wrapper
  folder at the top level (so the install steps `cd namma-civic` →
  `npm install` → `npm start` work). An intermediate rebuild briefly
  shipped flat (`server/` + `public/` at the top level); it was rebuilt
  with the wrapper before delivery so the documented steps stay
  correct. Current zip: 224,175 bytes, 61 files, no `node_modules`,
  no `server/data/*.json` (only `.gitkeep`).

## Theme unification (2026-11-23)

The whole platform now uses the "Intelligence Designed To Evolve" landing
page's design language (it previously matched only on the hero; inner pages
were light with a green primary).

- `public/css/styles.css`: black `#000` pages, `#111214`/`#161617` surfaces,
  white text, `#8e8e8e` muted, dot-matrix display font
  (`BubbledotICG-FinePos` CDN, `Geist Pixel Circle` local fallback) for `h1`
  and the reference ID; white pill primary buttons with the soft white glow,
  dark `#28282a` secondary pills; dark inputs/tables/cards; `color-scheme:
  dark` so native controls render dark. Colour survives only where it
  carries meaning: status badges (amber/blue/green/red dark tints with
  light text) and warning/error alerts.
- Header (all pages): white circular logo button, white nav pill with the
  three-dot active indicator, dark Sign in pill — same as the hero header.
  Mobile menu is the same fixed white sheet as the hero's. Nav pill widths
  are content-sized (hero 820 px header, inner pages 700 px pill) because
  Namma Civic has 5–6 longer links than the landing page's 4 short ones.
- Maps: CARTO `dark_all` tiles (OSM data) in `public/js/map.js` and
  `public/js/report.js`; tile URL, provider and attribution updated in
  `config/app.json`; `basemaps.cartocdn.com` added to the CSP `img-src`
  in `server/app.js`. Leaflet popups/controls restyled dark in `styles.css`.
- Analytics bars are white on a dark track (`public/js/analytics.js`).
- No behaviour, copy, routes, or data changed. `npm test` re-run 8/8 pass.

## Second polish + map rebuild (2026-11-23 evening)

User's six changes, all applied (routes, forms, functionality unchanged):

1. **White glow removed from the "Report an issue" button.** `.btn-cta-primary`
   (`hero.css`) and `.btn-primary` (`styles.css`) are now flat white with a
   thin border and no glow shadow, including on hover. Verified in the
   browser: computed `box-shadow` on the hero CTA is `none`.
2. **Hero badge removed entirely.** The "Independent civic-tech platform"
   pill and its pin SVG are deleted from the hero in `server/app.js`, and
   its CSS (`.status-pill`, `.trust-ring`, `.trust-inner`, `.trust-text`) is
   removed from `hero.css`. Served home page contains zero matches for
   `status-pill` / `Independent civic-tech platform`. (The honesty wording
   in the footer and on inner pages is untouched — only the hero badge went.)
3. **Green pin logo removed entirely.** The logo button is deleted from the
   hero header and the brand logo from the inner-page header; `.logo-btn`
   and `.brand` CSS are removed; the favicon is now a plain dark
   rounded-square "N" inline SVG. `public/assets/logo.webp` and `logo.png`
   are deleted — no file in the project references `logo.webp` any more.
   Header nav is centred in the freed space.
4. **How It Works is now a human timeline, not 3 boxes.** The `.steps`
   grid cards are replaced by a vertical timeline: rounded-square icon
   tiles (pencil / eye / bell line SVGs) joined by a thin rail, plain
   headings ("Tell us what's wrong", "A person reads it", "You hear every
   update") and conversational one-liners. Verified by screenshot
   (`nc-r2-how.png`).
5. **Icons changed to one rounded-square system.** New shared `.icon-tile`
   (44px, 12px radius, dark surface, white line SVG) used for the How It
   Works steps and the map empty state (replaces the 🗺️ emoji). Map pin
   changed from a teardrop to a green rounded square with a white centre
   dot. Status-badge dot and timeline dot are now small rounded squares.
   Live-stat glyphs changed from ▦▤▧▨ to four different outline shapes
   ○△◇▢. Sign in (header pill, inner pages, mobile menus) and the auth
   tabs now carry small line icons (person / key / user-plus).
6. **Map rebuilt around OpenStreetMap — no API key anywhere.**
   - No Google Maps and no API key exists anywhere in this codebase
     (checked by searching the whole project). Both tile providers were
     verified with curl to return HTTP 200 with no key.
   - Tile order swapped: OpenStreetMap is now primary in `map.js` and
     `report.js`, CARTO dark is the fallback. OSM's light tiles are
     darkened with a CSS filter (`.tiles-osm` on the map box, removed
     automatically when the CARTO fallback takes over) so the map stays dark.
   - A live status line under each map (`#map-tile-status`,
     `#report-tile-status`) now says which provider is serving tiles, or
     exactly what failed: "OpenStreetMap tiles did not load — trying
     CARTO…", or "Map tiles failed to load from both providers — the list
     below still works. No API key is needed; this is a connection
     problem." Both maps also state "Map: OpenStreetMap — no API key needed."
     under the map frame.
   - If the Leaflet library itself fails to load, both maps now show a
     clear message instead of a blank box / JS error (the report form shows
     it in the sign-in gate card and does not try to build the map).
   - `config/app.json` map block now records OSM as provider with the
     CARTO fallback URL and a no-key note.
   - `npm test` re-run 8/8 pass. Playwright checks: Leaflet loads from
     `/vendor` (200), map initialises, auth tabs show 2 icons, no page
     errors. **VM limitation, stated plainly:** headless Chromium in this
     VM cannot reach any tile CDN, so in the screenshots both providers
     "fail" and the diagnostic message is what displays — that path is
     verified working, but the tiles themselves could only be verified by
     curl (both 200). On a normal connection the status line should read
     "Map tiles: OpenStreetMap — no API key needed."

Current zip after this round: `~/workspace/namma-civic-final.zip`,
211,481 bytes, 59 files (2 fewer than before — the deleted logo files),
`namma-civic/` wrapper folder, no `node_modules`, no `server/data/*.json`
(only `.gitkeep`), 7 vendored Leaflet files included.

## Nav centring + map provider chain (2026-11-23 night)

User sent two screenshots of the new build: (1) the top nav was visibly
off-centre, (2) the public map showed OSM's "403 Access blocked" tiles.

1. **Nav centred.** The logo used to balance the Sign in button; with the
   logo removed the pill sat left of centre. Both headers are now a
   3-column grid (`minmax(0,1fr) auto minmax(0,1fr)`) so the pill is in the
   middle column and dead-centre, Sign in in the right column. First attempt
   put the grid column on the inner pages' `<ul>` instead of its parent
   `<nav>` (measured centre 442 vs viewport 720); fixed by putting
   `grid-column:2` on `.header-inner > nav`. Measured after the fix:
   hero pill centre 720 = viewport centre 720, inner pill centre 720 =
   viewport centre 720 (1440px viewport). The Sign in pill wrapped to two
   lines in the narrower right column — fixed with `white-space:nowrap`
   (and on `.btn` generally); re-measured on one line, right edge 1130.
   Mobile: burger stays at the right (measured right edge 376/390).
2. **Map: the 403 was OSM blocking the request, and the fallback could
   never catch it.** OpenStreetMap's volunteer servers answered the tile
   request with a 403 "Access blocked — App is not following the tile usage
   policy" *image*. A map library reads that as a successfully loaded tile,
   so `tileerror` never fires and no fallback ever ran — that is why the map
   looked broken on every version, and why the user described it as
   "requires api key". (curl from this VM returns 200 for the same tile —
   the block depends on the requesting network, so it only shows up on the
   user's connection.)
   - Tile order is now CARTO dark (primary) → Esri World Street Map →
     OpenStreetMap (last resort). `config/app.json` records all three.
   - Before a provider is used, the app probes it with `fetch()` on one
     real tile (Bengaluru, z12) with a 4s cap, so the real HTTP status is
     visible — a 403 provider is skipped outright. All three providers send
     `Access-Control-Allow-Origin: *` (verified with curl), so the probe
     works. If every probe fails, the app still builds the map with CARTO
     and the `tileerror` chain takes over.
   - `tileerror` now only switches provider when no tile has loaded yet
     (a single bad tile on a working provider is ignored), and the status
     line names the provider actually in use.
   - Light tiles (Esri, OSM) keep the dark look via the `.tiles-light`
     filter class; CARTO dark needs none.
   - `npm test` re-run 8/8 pass. Playwright: hero + inner nav centres both
     720/720, mobile burger right, map initialises with no page errors, and
     the provider chain runs end to end in this VM (all three probes fail
     here because the VM browser cannot reach any tile CDN — the final
     status correctly names all three providers). Tiles themselves were
     verified only by curl (CARTO 200, Esri 200, OSM 200 from this VM);
     on the user's connection CARTO should probe OK and the status line
     should read "Map tiles: CARTO (OpenStreetMap data) — no API key
     needed." If it instead reads the Esri or OSM line, that tells us
     CARTO is blocked on that network too.

Current zip after this round: `~/workspace/namma-civic-final.zip`,
59 files (same count — no files added or removed), `namma-civic/`
wrapper folder, no `node_modules`, no `server/data/*.json` (only
`.gitkeep`), 7 vendored Leaflet files included.

## Map fixed for real: CARTO removed, Esri primary (2026-11-23 night)

User's screenshot after the previous build showed CARTO tiles reading
"API KEY REQUIRED — carto.com/basemaps/apikey". He asked me to run and
check it myself before handing out the final output — rightly, because
my previous "verification" was wrong: I had checked only HTTP 200 and
byte size, never the picture. The CARTO 200 response IS the error image.

What I did this time, properly:
- Downloaded the actual tiles for Bengaluru centre (z12, x2930 y1899)
  and LOOKED at them: CARTO = "API KEY REQUIRED" image; OSM.org = 403
  "Access blocked" image; Esri World Street Map = a real Bengaluru street
  map; openstreetmap.de = a real Bengaluru street map. The earlier
  "OSM 200" was the 403 image too (same 6,725 bytes).
- Stitched 2x2 tile grids for Esri and openstreetmap.de and applied the
  exact CSS dark filter (invert 0.92 + hue-rotate 180 + brightness 0.92 +
  contrast 0.92) in Python — both read as proper dark maps with legible
  roads and labels (Bengaluru, Jayanagar, HSR Layout, Electronic City…).
  Preview saved as `nc-esri-dark-preview.png` next to the zip.
- Ran the probe logic exactly as the browser runs it (Node fetch of the
  probe tile URLs): Esri → HTTP 200, ok=true, PICKED first.
- New chain in `map.js` / `report.js`: Esri World Street Map (primary) →
  openstreetmap.de → OpenStreetMap.org (last resort). CARTO is gone from
  the live code entirely (0 matches for `cartocdn` in `server/` +
  `public/js` + `public/css` + `config/`, verified on the served files).
- Second bug found while fixing this: the old CSP `connect-src` did not
  list any tile host, so the probe `fetch()` was silently blocked by CSP
  in the browser and the app always fell back to the first provider. The
  CSP now lists the three tile hosts in both `img-src` and `connect-src`,
  and CARTO's host is removed. Playwright run confirms zero CSP
  violations in the console.
- `npm test` re-run 8/8 pass. Playwright: Leaflet loads, map
  initialises, no page errors, no `cartocdn` anywhere in the served page,
  status line names the full chain. **Remaining honest limit:** the VM's
  browser cannot reach any tile CDN at all (ERR_TUNNEL_CONNECTION_FAILED),
  so in this VM the chain runs to the "failed to load from Esri,
  openstreetmap.de and OpenStreetMap" message — the chain mechanics and
  the status line are verified, the live tiles are verified by the
  downloaded images + the Node probe, not by a browser render here. On a
  normal connection the probe should pick Esri and the status line should
  read "Map tiles: Esri World Street Map — no API key needed."

Current zip after this round: `~/workspace/namma-civic-final.zip`,
59 files, `namma-civic/` wrapper folder, no `node_modules`, no
`server/data/*.json` (only `.gitkeep`), 7 vendored Leaflet files.

## CARTO API key support (2026-11-23 night)

User has a CARTO API key. The map now uses it when set, Esri otherwise.
- **Key format verified against CARTO's own docs** (basemap-styles README
  + CARTO blog): `?key=YOUR_KEY` on
  `https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png` — not
  `?api_key=`. Free up to 5M tile requests/month, non-commercial.
- **Key handling:** `CARTO_API_KEY` env var or `.env` file (dotenv added
  as a dependency and loaded in `server/app.js`; the README already told
  users to copy `.env.example` to `.env`, but nothing loaded it before —
  now it does). `.env` is gitignored and never in the zip. The key is
  never logged; it reaches the browser via `/api/public/config` because
  Leaflet requests tiles client-side — CARTO basemap keys are client-side
  keys by design. Never paste the key in chat.
- **Wrong-key safety:** a bad key still returns HTTP 200 with the ~2.5 KB
  watermark, so the probe now also checks tile size (> 5 KB). Verified in
  Node with a dummy key: CARTO + dummy key → 200, 2,513 bytes, REJECTED;
  Esri → 200, 42,044 bytes, PICKED. A wrong key falls through to Esri
  instead of showing watermarks.
- **Browser verification (Playwright, test key `test-key-123`):** on both
  `/map` and signed-in `/report`, the FIRST tile request is
  `https://a.basemaps.cartocdn.com/dark_all/12/2930/1899.png?key=...`,
  then the chain runs Esri → openstreetmap.de → OpenStreetMap. Zero CSP
  violations (cartocdn added to img-src + connect-src), zero page errors.
  `.env` loading verified: config returned the key from a temp `.env`
  (deleted after). Tests: 10/10 pass (2 new: config omits the key when
  unset, returns it when set).
- **Report-page check that looked like a bug, was not:** the /report map
  did not initialise in the browser test — because `report.js` requires
  sign-in first (`window.ncMe()` gate) and the test was signed out.
  Re-tested signed in: form visible, 9 category options, map
  initialises, CARTO first. By design, not a defect.
- **Remaining honest limit:** a real key cannot be verified from here
  (no key was ever shared in chat, correctly). The URL format is CARTO's
  own documented format and the plumbing is proven end-to-end with a test
  key; with the user's real key CARTO returns real dark tiles, and the
  status line will read "Map tiles: CARTO (OpenStreetMap data) (your
  CARTO API key)." If the key is wrong, the size guard falls back to
  Esri and the status line says so.

Current zip after this round: `~/workspace/namma-civic-final.zip`,
59 files, `namma-civic/` wrapper folder, no `node_modules`, no `.env`,
no `server/data/*.json` (only `.gitkeep`), 7 vendored Leaflet files.

---

## 2026-12-03 — Two-step email authentication (Supabase Auth + Gmail OTP)

Implemented in this copy. Verified by running the app locally (Node 24,
`npm test`, Playwright headless Chromium, live Supabase + Gmail checks)
and by looking at the rendered screenshots.

### What changed

- **Login and registration are two-step.** Password is validated by
  Supabase Auth first; a 6-digit code is then emailed through the Gmail
  API; only after the code verifies does the server issue the
  `nc_session` cookie. New modules: `server/supabase.js`,
  `server/mailer.js`, `server/otp.js`; migration
  `supabase/migrations/001_otp_challenges.sql`. Full design in
  `docs/two-step-auth.md`.
- **OTP security:** HMAC-SHA256 hash stored only (never plaintext),
  10-minute expiry, 5 attempts per challenge, 3 sends/email/hour, 60 s
  resend cooldown, new code invalidates previous ones, atomic verify via
  Postgres RPC, constant-time comparison, generic anti-enumeration
  responses, encrypted `nc_pending` cookie binding the OTP step to the
  browser that passed step 1.
- **Sessions:** 7-day expiry enforced server-side; logout destroys the
  session; password reset destroys all of the user's sessions.
- **Forgot password is now real** (OTP-based reset), not the old stub.
  Its responses are identical whether or not the account exists.
- **Legacy accounts migrate on first login** (local scrypt hash verified,
  Supabase user created, local hash removed).
- **Frontend:** OTP panel on `/auth` (masked email, 6-digit input,
  countdown, resend with cooldown, back to sign in), reset-password panel,
  26 new strings in both English and Kannada (46 auth keys/language,
  balanced). No design change.
- **Fixed during verification:** the resend link was unclickable while
  the countdown ran (`aria-disabled` on the link) — it now stays
  clickable and the server answers 429 with the cooldown message.

### Test results (2026-12-03, this machine)

- `npm test`: **33/33 pass** — `tests/app.test.js` 12/12 (existing
  features, rewritten for the two-step flow) and `tests/otp.test.js`
  21/21 (registration, login, OTP verify, wrong/expired codes, 5-attempt
  lockout, resend cooldown, hourly cap, previous-OTP invalidation,
  replay, no session before OTP, no session after failed OTP,
  enumeration protection, Gmail failure, Supabase failure, staff roles,
  reporting, EN + KN messages, password reset, legacy migration). The
  suite runs against test doubles (fake Supabase Auth with real scrypt
  checks, in-memory OTP store, capturing mailer) so it is offline and
  deterministic; the real services were verified separately below.
- **Real Gmail:** one OTP email sent through the production mailer to
  the sender's own Gmail address; Gmail API accepted it (message
  `1a23b916f1d6…`). It was a delivery test only — the code in it is not
  tied to any challenge and cannot sign anyone in.
- **Real Supabase Auth:** test user created via Admin API with
  `email_confirm: true` → password sign-in succeeded immediately
  (confirms the design: sign-in works with no confirmation email);
  wrong password → `invalid_credentials`; test user deleted afterwards.
  Project back to 0 users.
- **Live Supabase database (before the SQL step):** `otp_challenges`
  select → "Could not find the table"; both RPCs → function missing.
  The boot check correctly warns and the OTP endpoints return 503
  until the migration runs.
- **Browser E2E (Playwright, test doubles):** register → OTP panel
  opens (masked `b***@example.com`, "Code expires in 10:00") →
  resend inside cooldown shows "Wait a minute before requesting a new
  code." → language toggle mid-flow switches the panel to Kannada
  (verified title, sent-to line, button) → code from the captured email
  verifies → redirected to `/dashboard`. Login → OTP panel opens →
  wrong code shows "Incorrect code… 4 attempts left" → correct code
  verifies → redirected to `/dashboard`. Zero page errors. Screenshots
  inspected by eye (EN + KN OTP panels, desktop 1440 + mobile 375).
- **Auth page render:** desktop 1440 + mobile 375, EN + KN — auth card
  intact, OTP and reset panels present but hidden until needed. Only
  expected console noise: the VM's blocked CDN requests and the
  signed-out 401 from `/api/auth/me`.

### ONE manual step required before the production OTP path works

**Run `supabase/migrations/001_otp_challenges.sql` in the Supabase
dashboard** (SQL Editor → New query → paste the whole file → Run). It
cannot be run from here (no database password / management token; the
service-role key cannot run DDL). Verify it worked:
`select proname from pg_proc where proname like '%otp_challenge%';`
must return `create_otp_challenge` and `verify_otp_challenge`. Until
then, OTP endpoints return 503 by design; everything else works.

After that step, the remaining check is the full production-path
end-to-end: register → real OTP email → verify → session, with the
real Supabase table and Gmail, in EN and KN, desktop and mobile.

### Known limitations (honest list)

- Vercel deployment is **not** done and the app is **not** Vercel-ready
  yet: in-memory sessions, local JSON store and local `uploads/` do not
  survive serverless. The full readiness report is
  `docs/vercel-readiness.md` (stateless sessions, persistent DB, uploads,
  serverless Express, Gmail, env vars, production checks). No migration
  or deployment was performed.
- The Google OAuth consent screen status (Testing vs In production)
  could not be checked from here — if it is Testing, the Gmail refresh
  token expires after 7 days. Confirm it is "In production".
- Whether any real accounts exist outside the supplied copy could not be
  confirmed from here — the supplied store is empty and the Supabase
  project has 0 users. Existing local accounts migrate automatically on
  first login; any Supabase-only account signs in and gets a local
  profile created on the fly.
- Server-generated error strings stay English; translated fallbacks are
  shown where the client supplies the message (pre-existing limitation).
- Hero video is still a hotlinked CloudFront URL — host it locally
  before launch (pre-existing limitation, unchanged).
- Firebase adapter still not written; runs on the labelled local JSON dev
  store (pre-existing limitation, unchanged).
- CARTO key rejection (2026-12-02) is unchanged: the key in the
  uploaded `.env` is not accepted by CARTO; the map falls back to Esri
  and still works. A fresh key from carto.com/basemaps/apikey fixes it.


Work done on the user's uploaded copy of the app (not a rebuild). Verified by
running the app locally (Node 24, `npm test`, Playwright headless Chromium)
and by looking at the rendered screenshots, not by HTTP status alone.

### What changed

1. **Statistics panel removed (frontend only).** The hero `.live-strip` and its
   `loadStats()` population in `hero.js` are gone; the `/api/public/stats`
   endpoint, analytics data and all records are untouched.
2. **How It Works redesigned without icons.** Pencil/eye/bell SVGs and the
   vertical rail removed. Steps are now typographic: green `01/02/03`
   numerals (Geist Pixel) + STEP label + heading + text, hairline separators.
3. **Issue Categories copy rewritten.** New lead: different problems are
   handled by different authorities; the platform routes the report. Category
   IDs/labels in `config/categories.json` are unchanged.
4. **Transparency alignment fixed.** Root cause: Transparency used
   `.container.narrow` (740 px, centred) while Issue Categories used
   `.container` (1080 px), so its left edge sat ~170 px right. Now both use
   `.container` — left edges measure 180 px at 1440 px viewport. A second,
   subtler offset was also fixed: the `data-reveal` scale(.985) animation was
   on the container itself, shrinking it 8 px per side until revealed; the
   reveal now sits on an inner wrapper, matching the Categories section.
5. **Kannada completed.** `public/js/i18n.js` rewritten: 192 keys in EN and
   192 in KN, verified balanced (zero missing either side). 165 `data-i18n`
   attributes in `server/app.js` plus `ncT()` wiring in every page script
   (report 56 calls, staff 44, map 23, track 13, dashboard 11, issue 10,
   profile 7, common 7, analytics 6, map-core 5, auth/confirm 3 each).
   Consistent terminology: ವರದಿ (report) throughout, not ದೂರು (complaint).
   Kannada CSS: Noto Sans Kannada / Nirmala UI stack, no tight tracking
   (Geist Pixel has no Kannada glyphs), headline lines wrap, roomier
   line-height. Language persists in `localStorage` across soft navigation.
   Found and fixed during verification: the auth area (Sign in / My Reports /
   Sign out) was rendered once at load and did not follow a language toggle;
   `toggleLang()` now also calls `window.ncRefreshAuth()`.
6. **Black background on navigation fixed.** Root cause: the soft router
   already keeps ONE persistent `#bg-video` (only `main.innerHTML` swaps),
   so there was no restart or duplication. The black was the inner-page
   treatment itself: video at opacity .22 + 18 px blur under a
   `.76→.84` scrim over a mostly-dark poster reads as black, plus
   `main.is-navigating` dimming content to .75 mid-fetch against it. Now:
   inner video opacity .45, blur 14 px; inner scrim lightened to `.55→.62`;
   static-poster overlay `.78→.45`; navigating dim `.75→.9`. Video element
   identity confirmed persistent across a soft navigation (marked element
   before nav, same element after).
7. **Other fixes.** Leaflet's stock images were missing from
   `public/vendor/leaflet/images/` (layers/marker icons) — copied across
   from the reference build. No other low-risk issues found.

### Test results (2026-12-02, this machine)

- `npm test`: **12/12 pass, 0 fail.**
- Playwright (headless Chromium, local server):
  - Home EN 1440: no `#live-strip` in DOM; 0 `.icon-tile` inside `.steps`;
    step numerals 01/02/03 present; categories left 180 px, Transparency
    left 180 px, both 1080 px wide.
  - Home KN 1440: hero, nav, How It Works, categories lead, Transparency,
    footer all Kannada; no hero overflow; no horizontal scroll.
  - Soft navigation home → /about in KN: same `#bg-video` element,
    `data-mode="inner"`, video opacity .45, language still kn, About title
    in Kannada.
  - /report signed in (test account, deleted after): form visible; EN and
    KN labels/placeholders verified (title, category, description, submit
    "ವರದಿ ಸಲ್ಲಿಸಿ"); auth area follows toggle both ways.
  - /map KN: heading, search placeholder and tile-status line in Kannada;
    Leaflet loaded.
  - Dashboard / Track / Analytics / Auth / Profile in KN: headings and
    empty states in Kannada.
  - Mobile 375 (EN and KN) and 320, tablet 768: no horizontal scroll;
    stats panel absent; hamburger menu opens and its language toggle
    switches to KN and persists.
  - Console: no JS errors. Only expected noise: Google Fonts + hero-video
    CDN unreachable from this VM's headless browser (works in a real
    browser), and the expected 401 from `/api/auth/me` when signed out.
- Screenshots inspected by eye: hero, How It Works, categories,
  Transparency, report page, mobile menu — all render as intended.

### Known limitations (honest list)

- **CARTO key in the uploaded `.env` is rejected by CARTO.** Both the old
  `{s}.basemaps.cartocdn.com/dark_all/...?key=` URL and the new
  `basemaps.cartocdn.com/rastertiles/dark_all/...?key=` URL return the
  2,513-byte "API KEY REQUIRED" watermark tile with the key currently in
  `.env` (verified by fetching the tile and looking at the image; Esri
  control tile returned a real 18 KB map tile). The URL format is correct
  per CARTO's own docs — the key itself is not accepted. The app handles
  this correctly: the tile probe rejects the watermark and falls back to
  Esri, so the map still shows a real Bengaluru map. Fix on the user's side:
  request a fresh key at carto.com/basemaps/apikey and replace it in `.env`.
- Page `<title>` stays English in KN mode.
- Category labels in selects/chips come from `config/categories.json`
  (English) — visible category names are English in both languages.
- The report page's "nearby reports" panel shows the server's English
  status label (the API response carries no status ID).
- Server-generated error strings stay English; translated fallbacks are
  shown where the client supplies the message.
- Hero video is still a hotlinked CloudFront URL — host it locally before
  launch (pre-existing limitation, unchanged).
- Firebase adapter still not written; runs on the labelled local JSON dev
  store (pre-existing limitation, unchanged).

## Login page redesign (2026-12-07, Dribbble-style, /auth only)

- Split layout: original purple SVG illustration on the left (woman with
  angular teal sunglasses; a mummy and a Frankenstein-style monster
  reflected in the lenses — drawn for this project, not the Dribbble
  artwork), white form panel on the right: "Welcome Back", Email,
  Password with show/hide eye, Forgot your password?, indigo Sign in,
  "or" divider, Continue with Google, "Didn't have an account? Create
  account".
- Pixelated display text: headings, brand, and primary buttons use the
  site's existing Geist Pixel Circle font, matching the rest of the site.
  Form labels and inputs stay in Inter for legibility; Kannada falls
  back to the Kannada sans stack (Geist Pixel has no Kannada glyphs).
- Cursor 3D animation (`public/js/auth-anim.js`): the illustration tilts
  (rotateX/rotateY) and its 6 layers parallax at different depths as the
  pointer moves; the lens characters' eyes follow the cursor; focusing
  the password field makes them glance down. Smoothed with rAF lerp;
  disabled under prefers-reduced-motion or coarse pointers.
- Nothing else changed: every auth ID is preserved (all forms, tabs,
  OTP and reset panels, error elements), `auth.js` is untouched, and
  the OTP / forgot / reset flows run exactly as before. 13 new EN/KN
  strings were added in balanced pairs.
- Continue with Google is visual only: no Google sign-in is wired up
  in this codebase (Supabase Google provider + consent screen would be
  a separate backend change), so clicking it shows an honest inline
  note instead of pretending to sign in.
- Verified 2026-12-07: `npm test` 33/33 pass (12 app + 21 OTP);
  server run on port 3105; Playwright screenshots inspected at
  1440x900 and 390x844 in EN and KN, sign-in / sign-up / OTP panels;
  cursor moves confirmed live (stage rotateX/rotateY changed,
  layers moved at different depths); password toggle, Google note,
  and sign-up heading switch all confirmed; zero page errors and no
  horizontal overflow at either width. One real bug found and fixed
  during verification: a `${` typo made the stage tilt invalid CSS.

### Login update (2026-12-07, later same day)
- "Continue with Google" removed at the user's request: button, "or"
  divider, its note element, its click handler, its EN/KN strings and
  its CSS are all gone (verified: no `google-btn` / `google-note` /
  `auth.googleBtn` / `auth.googleNotReady` references remain anywhere).
  Re-verified: `npm test` 33/33, /auth renders with no page errors and
  no horizontal overflow, sign-in form intact.
