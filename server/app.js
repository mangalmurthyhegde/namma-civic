// Namma Civic — Express server: pages + API. All privileged logic server-side.
// Firebase-gated: when FIREBASE_* env is absent, the local JSON dev store is used
// and the UI/README say so honestly. No demo data anywhere.
'use strict';
require('dotenv').config(); // loads .env (CARTO_API_KEY etc.) — never commit real values
// Load .env.local for local-dev secrets (Supabase, Gmail, OTP). dotenv never
// overrides a variable that is already set, so real process env wins, values
// from .env win over .env.local, and a missing .env.local is silently ignored
// (production/Vercel use dashboard env vars instead).
require('dotenv').config({ path: '.env.local' });
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');
const { verifyPassword, newId, newReferenceId, generalisedLocation, encryptPending, decryptPending } = require('./auth');
const { stripMetadata } = require('./exif');
const { getAuthClient, getAdminClient, isSupabaseConfigured } = require('./supabase');
const storage = require('./storage');
const otp = require('./otp');

const app = express();
// Vercel runs behind a proxy: trust it so secure cookies and the rate
// limiters see the real client IP.
app.set('trust proxy', 1);
// Express 4 does not forward rejections from async route handlers to the
// error middleware; wrap async handlers so a rejected promise becomes a
// 500 via next(err) instead of crashing the process.
for (const m of ['get', 'post', 'patch']) {
  const orig = app[m].bind(app);
  app[m] = (pathArg, ...handlers) => orig(pathArg, ...handlers.map(h => (typeof h === 'function' && h.constructor.name === 'AsyncFunction' ? async (req, res, next) => Promise.resolve(h(req, res, next)).catch(next) : h)));
}
const PORT = process.env.PORT || 3000;
const appConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'app.json'), 'utf8'));
const categories = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'categories.json'), 'utf8')).categories;

app.use(helmet({ contentSecurityPolicy: false })); // CSP set below with Leaflet/CDN allowances
app.use(async (req, res, next) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://tile.openstreetmap.org https://tile.openstreetmap.de https://server.arcgisonline.com https://*.basemaps.cartocdn.com; connect-src 'self' https://nominatim.openstreetmap.org https://tile.openstreetmap.org https://tile.openstreetmap.de https://server.arcgisonline.com https://*.basemaps.cartocdn.com; media-src 'self' https://d8j0ntlcm91z4.cloudfront.net; frame-src 'none'; object-src 'none'; base-uri 'self'");
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/assets', express.static(path.join(__dirname, '..', 'public', 'assets')));
app.use('/css', express.static(path.join(__dirname, '..', 'public', 'css')));
app.use('/js', express.static(path.join(__dirname, '..', 'public', 'js')));
app.use('/fonts', express.static(path.join(__dirname, '..', 'public', 'fonts')));
app.use('/vendor', express.static(path.join(__dirname, '..', 'public', 'vendor')));
// Local-dev fallback only: when Supabase Storage is configured, photos live
// in the private bucket and are served only via /api/files/:name (auth
// checked). The static fallback is mounted only for local dev without
// Supabase, where uploads/ is the store.
if (!storage.isStorageConfigured()) app.use('/uploads', express.static(storage.UPLOAD_DIR));

// ---------- sessions (stateless JWT in httpOnly cookie) ----------
// Sessions are signed JWTs (HS256, SESSION_SECRET) — no server state, so
// they survive across serverless invocations. A session is created ONLY
// after both auth steps succeed (password via Supabase Auth + Gmail OTP).
// The token carries { sub, role, tv, iat, exp } (see server/session.js);
// tv (tokenVersion) must match the user's current tokenVersion in the
// store, so a password reset invalidates all earlier tokens at once.
// Logout is "delete the cookie": there is nothing server-side to delete.
const { SESSION_TTL_MS, signSession, verifySessionToken } = require('./session');
function sessionCookieOpts(maxAgeMs) {
  return { httpOnly: true, sameSite: 'lax', path: '/', maxAge: maxAgeMs, secure: process.env.NODE_ENV === 'production' };
}
function createSession(res, user) {
  const token = signSession(user); // throws when SESSION_SECRET is missing
  res.cookie('nc_session', token, sessionCookieOpts(SESSION_TTL_MS));
  return token;
}
// Invalidate every session for a user by bumping their tokenVersion.
async function invalidateUserSessions(userId) {
  const user = await store.get('users', userId);
  if (!user) return;
  await store.update('users', userId, { tokenVersion: (user.tokenVersion || 0) + 1 });
}
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => { const [k, ...v] = p.trim().split('='); if (k) out[k] = decodeURIComponent(v.join('=')); });
  return out;
}
async function currentUser(req) {
  const token = parseCookies(req).nc_session || (req.headers.authorization || '').replace(/^Bearer /i, '');
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (!payload) return null;
  const user = await store.get('users', payload.sub);
  if (!user) return null;
  if ((user.tokenVersion || 0) !== (payload.tv || 0)) return null;
  return user;
}
async function requireAuth(req, res, next) {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Sign in required.' });
    req.user = u; next();
  } catch (err) { next(err); }
}
const STAFF_ROLES = ['super_admin', 'department_admin', 'reviewer', 'auditor'];
function requireStaff(...roles) {
  return async (req, res, next) => {
    try {
      const u = await currentUser(req);
      if (!u || !u.role || !STAFF_ROLES.includes(u.role)) return res.status(403).json({ error: 'Staff access required. This area is not available to citizen accounts.' });
      if (roles.length && !roles.includes(u.role)) return res.status(403).json({ error: 'Your role does not allow this action.' });
      req.user = u; next();
    } catch (err) { next(err); }
  };
}
async function audit(actor, action, reportId, detail) {
  await store.insert('auditLog', { id: newId('audit'), at: new Date().toISOString(), actorId: actor ? actor.id : null, actorRole: actor ? (actor.role || 'citizen') : 'system', action, reportId: reportId || null, detail: detail || '' });
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) +
    ' ' + new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
}
const STATUSES = { submitted: 'Submitted', under_review: 'Under Review', assigned: 'Assigned', in_progress: 'In Progress', resolved: 'Resolved', rejected: 'Rejected', duplicate: 'Duplicate', more_info: 'More Information Required', closed: 'Closed' };
const catLabel = id => (categories.find(c => c.id === id) || {}).label || id;

// ---------- rate limits ----------
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: parseInt(process.env.AUTH_RATE_LIMIT_MAX || '20', 10) || 20, standardHeaders: true, legacyHeaders: false });
const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: parseInt(process.env.OTP_RATE_LIMIT_MAX || '10', 10) || 10, standardHeaders: true, legacyHeaders: false });
const submitLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

// CSRF guard for the auth mutation endpoints: a browser fetch always sends an
// Origin header; requests without one (curl, tests, same-origin form posts
// from older clients) are allowed, but a present Origin must match this host.
// Combined with sameSite:'lax' cookies, a malicious site cannot drive the
// OTP flow from another origin.
function sameOrigin(req, res, next) {
  const origin = req.headers.origin;
  if (!origin) return next();
  try {
    if (new URL(origin).host === (req.headers.host || '')) return next();
  } catch { /* fall through to rejection */ }
  return res.status(403).json({ error: 'Cross-origin request rejected.' });
}

// ---------- two-step auth helpers ----------
// Supabase is the password authority; the local users record stays the
// profile + roles store. Supabase access/refresh tokens are NEVER stored or
// returned to the browser — signInWithPassword is used only to verify the
// password, then its session is discarded.
async function supabaseSignIn(email, password) {
  const client = getAuthClient();
  if (!client) return { error: { code: 'not_configured' } };
  let result;
  try {
    result = await client.auth.signInWithPassword({ email, password });
  } catch {
    return { error: { code: 'supabase_unavailable' } };
  }
  const { data, error } = result;
  if (error) {
    // Supabase checks the password first, then confirmation. A user created
    // before this change may be unconfirmed: repair that through the Admin
    // API (the supported email_confirm mechanism) and retry once.
    if (error.code === 'email_not_confirmed' && data && data.user) {
      const admin = getAdminClient();
      if (admin) {
        let repaired;
        try {
          repaired = await admin.auth.admin.updateUserById(data.user.id, { email_confirm: true });
        } catch {
          return { error: { code: 'supabase_unavailable' } };
        }
        if (!repaired.error) {
          let retry;
          try {
            retry = await client.auth.signInWithPassword({ email, password });
          } catch {
            return { error: { code: 'supabase_unavailable' } };
          }
          if (!retry.error) return { user: retry.data.user };
          return { error: { code: retry.error.code || 'invalid_credentials' } };
        }
      }
    }
    return { error: { code: error.code || 'invalid_credentials' } };
  }
  return { user: data.user };
}

async function supabaseCreateUser(email, password, name) {
  const admin = getAdminClient();
  if (!admin) return { error: { code: 'not_configured' } };
  // email_confirm: true is the supported Admin API mechanism so password
  // sign-in works regardless of the project's "Confirm email" setting.
  // Supabase sends NO email here. The app's own verification (Gmail OTP +
  // local emailVerified flag) is what gates the session.
  let result;
  try {
    result = await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { name: name || '' },
    });
  } catch {
    return { error: { code: 'supabase_unavailable' } };
  }
  const { data, error } = result;
  if (error) return { error: { code: error.code || 'create_failed', message: error.message } };
  return { user: data.user };
}

function pendingCookieOpts() { return sessionCookieOpts(otp.OTP_TTL_MS); }
function setPendingCookie(res, payload) {
  try {
    const token = encryptPending({ v: 1, ...payload, exp: Date.now() + otp.OTP_TTL_MS });
    res.cookie('nc_pending', token, pendingCookieOpts());
    return true;
  } catch {
    return false;
  }
}
function readPendingCookie(req) { return decryptPending(parseCookies(req).nc_pending); }
function clearPendingCookie(res) { res.clearCookie('nc_pending', { path: '/' }); }

// Start an OTP step for a user who just passed the password check.
// Returns { challengeId } on success, or { otpDeliveryFailed: true } when the
// challenge could not be delivered (the pending cookie is still set, so the
// user can press Resend). Never issues a session here.
async function startOtpStep(res, localUser, supabaseUserId, purpose) {
  const email = localUser.email;
  let result;
  try {
    result = await otp.requestOtp({ email, purpose });
  } catch (err) {
    if (err && err.code === 'OTP_COOLDOWN') return { error: { code: 'OTP_COOLDOWN', status: 429, retryAfterMs: err.retryAfterMs } };
    if (err && err.code === 'OTP_LIMIT') return { error: { code: 'OTP_LIMIT', status: 429 } };
    if (err && err.code === 'OTP_NOT_CONFIGURED') return { error: { code: 'OTP_NOT_CONFIGURED', status: 503 } };
    // Delivery / store failure: keep the pending cookie (challengeId null)
    // so the user can retry with Resend instead of signing in again.
    setPendingCookie(res, { email, supabaseUserId, localUserId: localUser.id, purpose, challengeId: null });
    return { otpDeliveryFailed: true };
  }
  setPendingCookie(res, { email, supabaseUserId, localUserId: localUser.id, purpose, challengeId: result.challengeId });
  return { challengeId: result.challengeId };
}

function mapOtpError(err) {
  if (!err || !err.code) return { status: 502, body: { error: 'The verification email could not be sent. Try again in a minute.' } };
  if (err.code === 'OTP_COOLDOWN') return { status: 429, body: { error: 'Wait a minute before requesting a new code.', retryAfterMs: err.retryAfterMs || 60000 } };
  if (err.code === 'OTP_LIMIT') return { status: 429, body: { error: 'Too many codes sent for this email. Try again in an hour.' } };
  if (err.code === 'OTP_NOT_CONFIGURED') return { status: 503, body: { error: 'Email verification is not configured yet. Contact the administrator.' } };
  return { status: 502, body: { error: 'The verification email could not be sent. Try again in a minute.' } };
}
const trackLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false });
const geoLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });
function haversineMetres(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ---------- page layout ----------
function layout(title, body, opts = {}) {
  const isHero = !!opts.hero;
  const pageScripts = Array.isArray(opts.pageScripts) ? opts.pageScripts : [];
  const needLeaflet = !!opts.leaflet;
  const headLeaflet = needLeaflet ? '<link rel="stylesheet" href="/vendor/leaflet/leaflet.css">' : '';
  const bodyLeaflet = needLeaflet ? '<script src="/vendor/leaflet/leaflet.js"></script><script src="/js/map-core.js"></script>' : '';
  const extraScripts = pageScripts.map(s => `<script src="${esc(s)}"></script>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — Namma Civic</title>
<meta name="description" content="Namma Civic — report local civic issues in Bengaluru and follow every update. Independent civic-tech project, not a government service.">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23111114'/%3E%3Ctext x='32' y='45' font-family='Arial,sans-serif' font-size='36' font-weight='700' fill='%23ffffff' text-anchor='middle'%3EN%3C/text%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/hero.css"><link rel="stylesheet" href="/css/auth-dribbble.css">
${headLeaflet}${opts.extraHead || ''}</head>
<body class="${isHero ? 'hero-page' : 'inner-page'}">
<div class="ambient-bg" id="ambient-bg" data-mode="${isHero ? 'hero' : 'inner'}" aria-hidden="true">
  <video class="ambient-video" id="bg-video" autoplay muted loop playsinline preload="metadata" poster="/assets/hero-poster.webp"><source src="${esc(appConfig.heroVideoUrl)}" type="video/mp4"></video>
  <div class="ambient-scrim"></div>
</div>
<a class="skip-link" href="#main">Skip to main content</a>
<header class="site-header" id="site-header" ${isHero ? 'hidden' : ''}><div class="container header-inner">
<nav aria-label="Primary"><ul class="nav-list">
<li><a href="/" data-nav="home" data-i18n="nav.home">Home</a></li>
<li><a href="/report" data-nav="report" data-i18n="nav.report">Report an issue</a></li>
<li><a href="/track" data-nav="track" data-i18n="nav.track">Track a report</a></li>
<li><a href="/map" data-nav="map" data-i18n="nav.map">Public Map</a></li>
<li><a href="/dashboard" data-nav="dashboard" data-i18n="nav.dashboard">My Reports</a></li>
<li><a href="/about" data-nav="about" data-i18n="nav.about">About</a></li>
</ul></nav>
<div class="header-actions"><button class="btn btn-secondary btn-sm lang-toggle" id="lang-toggle" type="button" aria-label="Switch language">ಕನ್ನಡ</button><span id="auth-area"><a class="btn btn-secondary btn-sm" href="/auth"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8"/></svg><span data-i18n="auth.signIn">Sign in</span></a></span>
<button class="burger" id="burger" aria-expanded="false" aria-controls="mobile-menu" aria-label="Open menu"><span></span><span></span><span></span></button></div>
</div><div class="mobile-menu" id="mobile-menu" hidden><nav aria-label="Mobile"><a href="/" data-i18n="nav.home">Home</a><a href="/report" data-i18n="nav.report">Report an issue</a><a href="/track" data-i18n="nav.track">Track a report</a><a href="/map" data-i18n="nav.map">Public Map</a><a href="/dashboard" data-i18n="nav.dashboard">My Reports</a><a href="/about" data-i18n="nav.about">About</a><button class="btn btn-secondary btn-sm lang-toggle mobile-lang-toggle" type="button">ಕನ್ನಡ</button><a href="/auth" class="btn btn-secondary"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8"/></svg><span data-i18n="auth.title">Sign in or create an account</span></a></nav></div></header>
<main id="main" data-page-scripts="${esc(pageScripts.join(','))}" data-leaflet="${needLeaflet ? '1' : '0'}" data-is-hero="${isHero ? '1' : '0'}">${body}</main>
<footer class="site-footer" id="site-footer" ${isHero ? 'hidden' : ''}><div class="container footer-grid">
<div><strong>Namma Civic</strong><p data-i18n="footer.disclaimerTitle">Independent civic-tech project. Not a government service.</p>
<p data-i18n="footer.text">Submitting a report here does not file a complaint with any authority. Reports are reviewed by the platform team and forwarded manually to the responsible authority where applicable — see <a href="/about">About</a> and <a href="/help">Help</a>.</p>
</div>
<div><h2 data-i18n="footer.explore">Explore</h2><ul><li><a href="/about" data-i18n="footer.about">About</a></li><li><a href="/help" data-i18n="footer.help">Help</a></li><li><a href="/map" data-i18n="footer.map">Public Map</a></li><li><a href="/analytics" data-i18n="footer.analytics">Analytics</a></li></ul></div>
<div><h2 data-i18n="footer.legal">Legal</h2><ul><li><a href="/privacy" data-i18n="footer.privacy">Privacy</a></li><li><a href="/terms" data-i18n="footer.terms">Terms</a></li><li><a href="/accessibility" data-i18n="footer.accessibility">Accessibility</a></li></ul></div>
</div><p class="container footer-note" data-i18n="footer.note">Bengaluru, Karnataka, India, English &amp; ಕನ್ನಡ, data stored in Asia/Kolkata time.</p></footer>
<div id="announcer" class="visually-hidden" aria-live="polite"></div>
<script src="/js/i18n.js"></script><script src="/js/common.js"></script>${bodyLeaflet}${extraScripts}${opts.extraJs || ''}</body></html>`;
}
function page(res, title, body, opts) { res.send(layout(title, body, opts)); }
function emptyState(icon, title, text, cta) {
  return `<div class="empty-state" role="status"><div class="empty-icon" aria-hidden="true">${icon}</div><h2>${esc(title)}</h2><p>${esc(text)}</p>${cta || ''}</div>`;
}
const DISCLAIMER = `<p class="notice"><strong data-i18n="disclaimer.strong">Independent project:</strong> <span data-i18n="disclaimer.text">Namma Civic is an independent civic-tech project, not a government service. Submitting a report here does not file a complaint with any authority.</span></p>`;

// ---------- static / landing pages ----------
app.get('/', async (req, res) => {
  const hero = `<section class="hero" aria-labelledby="hero-heading">
  <div class="hero-scrim" aria-hidden="true"></div>
  <div class="page">
  <header class="hero-header">
    <nav class="nav-pill" aria-label="Primary"><a href="/" class="active" aria-current="page" data-i18n="nav.home">Home</a><a href="/report" data-i18n="nav.report">Report an issue</a><a href="/track" data-i18n="nav.track">Track a report</a><a href="#how-it-works" data-i18n="nav.how">How It Works</a><a href="/map" data-i18n="nav.map">Public Map</a><a href="/about" data-i18n="nav.about">About</a></nav>
    <div class="hero-header-actions">
      <button class="lang-pill lang-toggle" type="button" aria-label="Switch language">ಕನ್ನಡ</button>
      <a class="signin-pill" id="hero-auth-pill" href="/auth"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8"/></svg><span data-i18n="auth.signIn">Sign in</span></a>
    </div>
    <button class="burger hero-burger" id="hero-burger" aria-expanded="false" aria-controls="hero-menu" aria-label="Open menu"><span></span><span></span><span></span></button>
  </header>
  <div class="hero-overlay" id="hero-overlay" hidden></div>
  <div class="hero-menu" id="hero-menu" hidden><nav aria-label="Mobile"><a href="/" class="active" aria-current="page" data-i18n="nav.home">Home</a><a href="/report" data-i18n="nav.report">Report an issue</a><a href="/track" data-i18n="nav.track">Track a report</a><a href="#how-it-works" data-i18n="nav.how">How It Works</a><a href="/map" data-i18n="nav.map">Public Map</a><a href="/about" data-i18n="nav.about">About</a><button class="btn btn-secondary btn-sm lang-toggle mobile-lang-toggle" type="button">ಕನ್ನಡ</button><a href="/auth" class="btn btn-secondary" id="hero-mobile-auth"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8"/></svg><span data-i18n="auth.signIn">Sign in</span></a></nav></div>
  <div class="hero-content">
    <h1 id="hero-heading" class="headline"><span class="visually-hidden" data-i18n="hero.titleSr">Namma Civic: Report local issues. Follow every update.</span><span class="headline-line" aria-hidden="true" data-i18n="hero.line1">Report local issues.</span><span class="headline-line" aria-hidden="true" data-i18n="hero.line2">Follow every update.</span></h1>
    <p class="subhead" data-i18n="hero.subhead">Report potholes, garbage, drainage, streetlight faults, and other civic problems in Bengaluru — then track progress in one place.</p>
    <div class="cta-row"><a class="btn-cta-primary" href="/report" data-i18n="hero.ctaPrimary">Report an issue</a><a class="btn-cta-secondary" href="/track" data-i18n="hero.ctaSecondary">Track a report</a></div>
  </div>
  </div></section>
  <section class="section landing-band" id="how-it-works"><div class="container narrow">
  <div><h2 data-i18n="how.title">How it works</h2>
  <p class="muted" data-i18n="how.lead">Three steps — and a member of the platform team handles every one of them.</p></div>
  <ol class="steps">
  <li><div><strong data-i18n="how.step1Title">Tell us what's wrong</strong><p data-i18n="how.step1Text">Sign in, say what happened and where it is, and add a photo if you have one. Two minutes, that's it.</p></div></li>
  <li><div><strong data-i18n="how.step2Title">A person reads it</strong><p data-i18n="how.step2Text">Someone on the platform team reads your report and passes it to the right team. Nothing here is auto-resolved or auto-closed.</p></div></li>
  <li><div><strong data-i18n="how.step3Title">You hear every update</strong><p data-i18n="how.step3Text">Your reference ID is your thread. Every status change lands on your dashboard, so you can always see where things stand.</p></div></li>
  </ol>
  <p class="muted" data-i18n="how.disclaimer">Reports are reviewed by the platform team and passed to the responsible authority. How quickly it is resolved depends on that authority — this platform cannot guarantee a resolution, and reporting here is not the same as filing with the authority.</p></div></section>
  <section class="section landing-band landing-band-alt"><div class="container">
  <div><h2 data-i18n="cats.title">Issue categories</h2><p class="muted" data-i18n="cats.lead">Pick the category that best matches your issue. Different problems are handled by different authorities — choose the closest match and the platform team will route your report to the right place.</p></div>
  <ul class="category-grid">${categories.map((c, idx) => `<li style="--stagger:${idx}"><a href="/report?category=${c.id}">${esc(c.label)}</a></li>`).join('')}</ul></div></section>
  <section class="section landing-band"><div class="container"><div><h2 data-i18n="transparency.title">Transparency</h2>
  <p data-i18n="transparency.text">Every report gets a status you can follow: Submitted, then Under Review, then Assigned, then In Progress, then Resolved. Rejected, Duplicate, More Information Required and Closed are also possible, each with a reason recorded in the audit trail. Status updates are labelled as entered by the platform team or imported from an authorised external system. We publish no performance figures or success rates — analytics on this site use only records stored in the database, and show their limitations.</p>
  <p class="cta-inline"><a class="btn btn-secondary" href="/analytics" data-i18n="transparency.analytics">View analytics</a> <a class="btn btn-secondary" href="/map" data-i18n="transparency.map">View public map</a></p></div></div></section>`;
  res.send(layout('Namma Civic — Report local issues. Follow every update.', hero, { hero: true, pageScripts: ['/js/hero.js'] }));
});

function staticPage(title, heading, html, key) {
  return async (req, res) => page(res, title, `<section class="section"><div class="container narrow"><h1${key ? ` data-i18n="${key}"` : ''}>${esc(heading)}</h1>${DISCLAIMER}${html}</div></section>`);
}
app.get('/about', staticPage('About', 'About Namma Civic', `
<p data-i18n="about.intro">Namma Civic is an independent community project that helps Bengaluru residents report public-infrastructure and civic-service problems and follow their status. It is <strong>not</strong> operated, endorsed by, or integrated with BBMP, the Greater Bengaluru Authority, Bengaluru Traffic Police, BWSSB, BESCOM, or any department, unless an authorised integration is added later.</p>
<h2 data-i18n="about.howTitle">How reports reach an authority</h2><p data-i18n="about.howText">Staff review each report, then <strong>manually forward</strong> it to the responsible authority or department where applicable. Forwarding is a manual, human process — it is not an automated filing, and this platform never implies an authority has accepted a complaint unless that acceptance is recorded on the report.</p>
<h2 data-i18n="about.whoTitle">Who reviews complaints</h2><p data-i18n="about.whoText">Authorised staff (super admin, department admin, reviewer/case officer, read-only auditor) review the queue. If nobody reviews a report, it stays in the queue with its original status and timestamp — nothing is auto-resolved or auto-escalated by the system. Escalation is a manual staff action.</p>
<h2 data-i18n="about.opsTitle">Operations</h2><p data-i18n="about.opsText">Responsible authority, department, locality, ward and zone are administrator-configurable because jurisdictions change. Where official data is unavailable, the platform labels it "unavailable" rather than inventing it.</p>
<h2 data-i18n="about.contactTitle">Contact</h2><p data-i18n="about.contactText">Contact details for the project team are configured by the administrator. No authority contact details are published here unless verified.</p>`, 'about.title'));
app.get('/privacy', staticPage('Privacy', 'Privacy notice', `
<p data-i18n="privacy.intro">We collect only the personal data needed to run this service: your name, email, optional phone number, the details of reports you submit, and staff actions on those reports. We never publish your phone, email, precise location, or photos publicly. Public map entries show only a generalised location (about 100–200 m), category and status, and only for reports you consented to share and staff approved.</p>
<h2 data-i18n="privacy.rightsTitle">Your rights</h2><p data-i18n="privacy.rightsText">Under India's Digital Personal Data Protection Act, 2023 and its rules, you may ask for notice, consent information, correction, and erasure of your personal data. In Profile, choose Request account deletion, or contact the administrator. Deletion requests are recorded and handled by the super admin; audit-log entries are retained without unnecessary personal data. <strong>This notice is not legal advice — seek legal review before launch.</strong></p>
<h2 data-i18n="privacy.dataTitle">Data handling</h2><p data-i18n="privacy.dataText">Photos are stripped of EXIF/GPS metadata server-side before storage. Data is stored via Firebase (when configured) or the local dev store (see README). No data is sold. Email/SMS notifications are sent only if a notification provider is configured and you consented.</p>
<h2 data-i18n="privacy.minorsTitle">Minors</h2><p data-i18n="privacy.minorsText">This service is intended for users aged 18 and over. If you are under 18, please ask a parent or guardian to report on your behalf.</p>
<h2 data-i18n="privacy.retentionTitle">Retention</h2><p data-i18n="privacy.retentionText">Retention and deletion rules are configuration, set before production use. See the README for the current configuration.</p>`, 'privacy.title'));
app.get('/terms', staticPage('Terms', 'Terms of use', `
<p data-i18n="terms.p1">By using Namma Civic you agree to report accurately, in good faith, and without personal data about other people (faces, vehicle registration numbers, or private information) in photos or descriptions. Abusive, false, or inappropriate reports may be rejected and the account reviewed by staff.</p>
<p data-i18n="terms.p2">This is an independent project, not a government service. Submitting a report does not file a complaint with any authority, does not guarantee a response or resolution, and creates no obligation on any authority. Response times are not promised.</p>
<p data-i18n="terms.p3">Accounts may be suspended for abuse. The platform is provided as-is; the operators are not liable for outcomes of reports forwarded to authorities.</p>`, 'terms.title'));
app.get('/accessibility', staticPage('Accessibility', 'Accessibility', `
<p data-i18n="accessibility.p1">Namma Civic targets WCAG 2.2 AA: semantic landmarks, correct heading order, full keyboard navigation, visible focus, labelled fields with accessible error messages, screen-reader announcements for submissions and status changes, scalable text, sufficient contrast, and reduced-motion support. The hero video has a Pause/Play control and a poster fallback. The public map always has a non-map list alternative.</p>
<p data-i18n="accessibility.p2">If you find an accessibility barrier, please report it via the Help page so it can be fixed.</p>`, 'accessibility.title'));
app.get('/help', staticPage('Help', 'Help', `
<h2 data-i18n="help.reportTitle">Reporting an issue</h2><p data-i18n="help.reportText">Sign in, choose a category, add a title and description (what happened, where, when), set the location on the map or by address, optionally add a photo, and submit. You will get a reference ID — keep it safe; only you (and authorised staff) can view the report.</p>
<h2 data-i18n="help.trackTitle">Tracking</h2><p data-i18n="help.trackText">Go to Track a report, sign in, and enter your reference ID. Your dashboard lists all your reports with their timelines.</p>
<h2 data-i18n="help.emergTitle">Emergencies</h2><p data-i18n="help.emergText"><strong>Not for emergencies.</strong> Hazards such as live wires, gas leaks, or suspected water contamination need the relevant emergency service. No helpline numbers are listed here because none have been verified — contact the relevant emergency service directly.</p>
<h2 data-i18n="help.brokenTitle">Something not working?</h2><p data-i18n="help.brokenText">Try refreshing the page. If a form fails, your entries are preserved after recoverable errors. Contact the administrator if the problem continues.</p>`, 'help.title'));

// ---------- app pages (continued below) ----------
// ---------- app pages ----------
app.get('/auth', async (req, res) => page(res, 'Sign in', `<section class="auth-split" id="auth-split">
<div class="auth-art-wrap" id="auth-art-wrap">
<a class="auth-art-brand" href="/"><span class="auth-brand-mark" aria-hidden="true">N</span><span>Namma Civic</span></a>
<div class="auth-art-stage" id="auth-art-stage" aria-hidden="true"><svg viewBox="0 0 640 620" role="img" aria-label="Illustration of a person wearing sunglasses reflecting two friendly monsters">
<defs>
<linearGradient id="artLensL" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d9488"/><stop offset="1" stop-color="#134e4a"/></linearGradient>
<linearGradient id="artLensR" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14b8a6"/><stop offset="1" stop-color="#0f766e"/></linearGradient>
<linearGradient id="artHair" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b0764"/><stop offset="1" stop-color="#1e1b4b"/></linearGradient>
<linearGradient id="artSkin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#96613a"/><stop offset="1" stop-color="#7c4a26"/></linearGradient>
<clipPath id="clipLensL"><path d="M168 252 L302 232 L306 322 L186 344 Z"/></clipPath>
<clipPath id="clipLensR"><path d="M338 232 L472 252 L454 344 L334 322 Z"/></clipPath>
</defs>
<g class="auth-art-layer" data-depth="0.15">
<circle cx="92" cy="96" r="46" fill="#7c3aed" opacity="0.35"/><circle cx="556" cy="120" r="30" fill="#f472b6" opacity="0.35"/><circle cx="560" cy="520" r="58" fill="#22d3ee" opacity="0.22"/><circle cx="70" cy="500" r="24" fill="#facc15" opacity="0.35"/>
<g fill="#fff" opacity="0.7"><circle cx="150" cy="180" r="4"/><circle cx="520" cy="200" r="4"/><circle cx="480" cy="70" r="3"/><circle cx="120" cy="380" r="3"/><circle cx="590" cy="420" r="4"/><circle cx="60" cy="250" r="3"/></g>
<g stroke="#fff" stroke-width="5" stroke-linecap="round" opacity="0.5"><path d="M500 470 l18 0 M509 461 l0 18"/><path d="M120 130 l16 0 M128 122 l0 16"/></g>
</g>
<g class="auth-art-layer" data-depth="0.3">
<path d="M320 48 C180 48 138 170 142 300 C144 380 132 470 118 540 L522 540 C508 470 496 380 498 300 C502 170 460 48 320 48 Z" fill="url(#artHair)"/>
<path d="M320 48 C240 48 196 110 188 180 C240 150 280 168 320 150 C360 168 400 150 452 180 C444 110 400 48 320 48 Z" fill="#6d28d9" opacity="0.55"/>
</g>
<g class="auth-art-layer" data-depth="0.45">
<path d="M196 540 C210 470 250 440 320 440 C390 440 430 470 444 540 L520 620 L120 620 Z" fill="#7c3aed"/>
<path d="M196 540 C210 470 250 440 320 440 C390 440 430 470 444 540 L470 620 L170 620 Z" fill="#5b21b6" opacity="0.6"/>
<rect x="292" y="380" width="56" height="80" rx="20" fill="url(#artSkin)"/>
<circle cx="196" cy="392" r="12" fill="#facc15"/><circle cx="444" cy="392" r="12" fill="#facc15"/>
<path d="M320 440 L320 470" stroke="#5b3418" stroke-width="4" stroke-linecap="round"/>
</g>
<g class="auth-art-layer" data-depth="0.6">
<ellipse cx="320" cy="272" rx="128" ry="148" fill="url(#artSkin)"/>
<path d="M196 250 C190 150 250 96 320 96 C390 96 450 150 444 250 C430 200 400 176 372 186 C360 150 330 168 320 146 C310 168 280 150 268 186 C240 176 210 200 196 250 Z" fill="url(#artHair)"/>
<path d="M212 236 L268 216 M428 236 L372 216" stroke="#2a0a4a" stroke-width="10" stroke-linecap="round"/>
<ellipse cx="252" cy="330" rx="20" ry="10" fill="#e11d48" opacity="0.25"/><ellipse cx="388" cy="330" rx="20" ry="10" fill="#e11d48" opacity="0.25"/>
<path d="M320 296 L312 336 L328 340" fill="none" stroke="#5b3418" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M272 392 C292 408 348 408 368 392 C352 380 288 380 272 392 Z" fill="#be123c"/>
<path d="M288 396 C306 402 334 402 352 396 C336 406 304 406 288 396 Z" fill="#881337"/>
</g>
<g class="auth-art-layer" data-depth="1">
<path d="M168 252 L302 232 L306 322 L186 344 Z" fill="url(#artLensL)"/>
<path d="M338 232 L472 252 L454 344 L334 322 Z" fill="url(#artLensR)"/>
<g clip-path="url(#clipLensL)">
<ellipse cx="238" cy="292" rx="52" ry="46" fill="#e7e5e4"/>
<g stroke="#d6d3d1" stroke-width="7"><path d="M188 268 L288 258 M186 292 L290 284 M190 316 L286 308"/></g>
<g class="lens-pupils"><circle cx="222" cy="288" r="11" fill="#fff"/><circle cx="256" cy="288" r="11" fill="#fff"/><circle cx="224" cy="288" r="5" fill="#1c1917"/><circle cx="258" cy="288" r="5" fill="#1c1917"/></g>
<path d="M222 318 Q238 326 254 318" fill="none" stroke="#78716c" stroke-width="4" stroke-linecap="round"/>
</g>
<g clip-path="url(#clipLensR)">
<rect x="356" y="238" width="96" height="92" rx="18" fill="#84cc16"/>
<path d="M356 238 L452 238 L452 262 L356 262 Z" fill="#1c1917"/>
<rect x="344" y="282" width="14" height="8" rx="3" fill="#a8a29e"/><rect x="452" y="282" width="14" height="8" rx="3" fill="#a8a29e"/>
<g stroke="#3f6212" stroke-width="4" stroke-linecap="round"><path d="M372 318 l14 6 M420 318 l14 6 M396 330 l0 8"/></g>
<g class="lens-pupils"><circle cx="386" cy="288" r="11" fill="#fff"/><circle cx="420" cy="288" r="11" fill="#fff"/><circle cx="388" cy="288" r="5" fill="#1c1917"/><circle cx="422" cy="288" r="5" fill="#1c1917"/></g>
<path d="M384 314 Q404 322 424 314" fill="none" stroke="#3f6212" stroke-width="4" stroke-linecap="round"/>
</g>
<g fill="none" stroke="#0d9488" stroke-width="12" stroke-linejoin="round" stroke-linecap="round"><path d="M168 252 L302 232 L306 322 L186 344 Z"/><path d="M338 232 L472 252 L454 344 L334 322 Z"/><path d="M306 272 L334 272"/><path d="M168 268 L138 252 M472 268 L502 252"/></g>
</g>
<g class="auth-art-layer" data-depth="1.25">
<path d="M196 250 L252 336 L232 344 L178 262 Z" fill="#fff" opacity="0.35"/>
<path d="M372 240 L420 322 L404 328 L358 250 Z" fill="#fff" opacity="0.3"/>
<g fill="#fff"><circle cx="486" cy="180" r="5" opacity="0.9"/><circle cx="140" cy="420" r="4" opacity="0.7"/></g>
</g>
</svg></div>
<div class="auth-art-caption"><strong data-i18n="auth.tagline">Report local issues. Follow every update.</strong><p data-i18n="auth.taglineSub">Potholes, garbage, drainage, streetlights — reported in two minutes, tracked in one place.</p></div>
<span class="auth-art-hint" data-i18n="auth.moveHint">Move your cursor — the illustration follows it.</span>
</div>
<div class="auth-form-wrap"><div class="auth-form-inner">
<div class="auth-form-top"><button class="btn btn-secondary btn-sm lang-toggle" type="button" aria-label="Switch language">ಕನ್ನಡ</button></div>
<div class="auth-heading-block"><h1 id="auth-heading" data-i18n="auth.welcomeBack">Welcome Back</h1><p class="auth-sub" id="auth-sub" data-i18n="auth.welcomeSub">Sign in to report civic issues in Bengaluru and follow every update.</p></div>
<div class="card surface-card" id="auth-card"><div class="tabs" role="tablist" aria-label="Authentication" hidden>
<button id="tab-signin" role="tab" aria-selected="true" aria-controls="panel-signin"><span data-i18n="auth.signinTab">Sign in</span></button>
<button id="tab-signup" role="tab" aria-selected="false" aria-controls="panel-signup"><span data-i18n="auth.signupTab">Create account</span></button></div>
<div id="panel-signin" role="tabpanel" aria-labelledby="tab-signin">
<form id="signin-form" novalidate>
<div class="field"><label for="si-email" data-i18n="auth.email">Email</label><input id="si-email" name="email" type="email" required autocomplete="email" placeholder="name@example.com"></div>
<div class="field"><label for="si-password" data-i18n="auth.password">Password</label><div class="auth-pw-wrap"><input id="si-password" name="password" type="password" required autocomplete="current-password" placeholder="••••••••"><button class="auth-pw-toggle" type="button" data-target="si-password" aria-label="Show password" data-i18n-aria="auth.showPw" aria-pressed="false"><svg class="eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><path d="M9.9 4.24A9.5 9.5 0 0 1 12 4c6.5 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68M6.61 6.61A13.5 13.5 0 0 0 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.39-1.61M2 2l20 20"/><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/></svg></button></div></div>
<p class="form-error" id="si-error" role="alert" hidden></p>
<div class="auth-row-between"><a href="#" id="forgot-link" data-i18n="auth.forgot">Forgot your password?</a></div>
<p class="muted" id="forgot-msg"></p>
<button class="auth-btn-primary" type="submit" data-i18n="auth.signinBtn">Sign in</button></form>
<p class="auth-switch"><span data-i18n="auth.noAccount">Didn’t have an account?</span> <a href="#" id="switch-to-signup" data-i18n="auth.signupTab">Create account</a></p></div>
<div id="panel-signup" role="tabpanel" aria-labelledby="tab-signup" hidden>
<form id="signup-form" novalidate>
<div class="field"><label for="su-name" data-i18n="auth.name">Full name</label><input id="su-name" name="name" type="text" required autocomplete="name" minlength="2" placeholder="Your full name"></div>
<div class="field"><label for="su-email" data-i18n="auth.email">Email</label><input id="su-email" name="email" type="email" required autocomplete="email" placeholder="name@example.com"></div>
<div class="field"><label for="su-phone" data-i18n="auth.phone">Phone (optional, +91 format)</label><input id="su-phone" name="phone" type="tel" autocomplete="tel" placeholder="+91 98765 43210"><p class="hint" data-i18n="auth.phoneHint">Optional. An Indian mobile is not assumed — international numbers are accepted.</p></div>
<div class="field"><label for="su-password" data-i18n="auth.password">Password</label><div class="auth-pw-wrap"><input id="su-password" name="password" type="password" required autocomplete="new-password" minlength="8" placeholder="••••••••"><button class="auth-pw-toggle" type="button" data-target="su-password" aria-label="Show password" data-i18n-aria="auth.showPw" aria-pressed="false"><svg class="eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg><svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><path d="M9.9 4.24A9.5 9.5 0 0 1 12 4c6.5 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68M6.61 6.61A13.5 13.5 0 0 0 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.39-1.61M2 2l20 20"/><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/></svg></button></div><p class="hint" data-i18n="auth.passwordHint">At least 8 characters. Your password is checked securely and never stored in plain text.</p></div>
<div class="field checkbox"><input id="su-consent" type="checkbox" required><label for="su-consent" data-i18n="auth.consent">I agree to the <a href="/terms">Terms</a> and have read the <a href="/privacy">Privacy notice</a>. I consent to my contact details being stored to manage my reports.</label></div>
<p class="form-error" id="su-error" role="alert" hidden></p>
<button class="auth-btn-primary" type="submit" data-i18n="auth.signupBtn">Create account</button></form>
<p class="auth-switch"><span data-i18n="auth.haveAccount">Already have an account?</span> <a href="#" id="switch-to-signin" data-i18n="auth.signinTab">Sign in</a></p></div></div>
<div class="card surface-card" id="panel-otp" hidden>
<h2 data-i18n="auth.otp.title">Check your email</h2>
<p class="muted" id="otp-sent-to"></p>
<form id="otp-form" novalidate>
<div class="field auth-otp-code"><label for="otp-code" data-i18n="auth.otp.codeLabel">Verification code</label><input id="otp-code" name="code" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" required autocomplete="one-time-code" data-i18n-ph="auth.otp.codePh" placeholder="6-digit code"><p class="hint" id="otp-expiry"></p></div>
<p class="form-error" id="otp-error" role="alert" hidden></p>
<button class="auth-btn-primary" type="submit" id="otp-submit" data-i18n="auth.otp.verifyBtn">Verify and sign in</button></form>
<p class="muted auth-otp-links"><a href="#" id="otp-resend" data-i18n="auth.otp.resend">Resend code</a> | <a href="#" id="otp-back" data-i18n="auth.otp.back">Back to sign in</a></p>
<p class="muted" data-i18n="auth.otp.neverShare">Never share this code with anyone. Namma Civic staff will never ask for it.</p></div>
<div class="card surface-card" id="panel-reset-password" hidden>
<h2 data-i18n="auth.reset.title">Set a new password</h2>
<form id="reset-form" novalidate>
<div class="field"><label for="rp-password" data-i18n="auth.reset.newPassword">New password</label><input id="rp-password" name="password" type="password" required autocomplete="new-password" minlength="8"></div>
<div class="field"><label for="rp-confirm" data-i18n="auth.reset.confirmPassword">Confirm new password</label><input id="rp-confirm" name="passwordConfirm" type="password" required autocomplete="new-password" minlength="8"></div>
<p class="form-error" id="rp-error" role="alert" hidden></p>
<button class="auth-btn-primary" type="submit" data-i18n="auth.reset.setBtn">Set new password</button></form>
<p class="muted" id="rp-done" hidden></p></div>
<p class="auth-fineprint" data-i18n="auth.staffNote">Staff accounts are not created here. Staff are invited by an administrator; the staff portal is separate and not linked from public navigation.</p>
<a class="auth-back" href="/">Back to home</a>
</div></div>
</section>`, { pageScripts: ['/js/auth.js', '/js/auth-anim.js'] }));

app.get('/report', async (req, res) => page(res, 'Report an issue', `<section class="section"><div class="container narrow">
<div class="page-intro">
  <p class="eyebrow" data-i18n="report.eyebrow">Bengaluru Civic Reporting</p>
  <h1 data-i18n="report.heading">Report an issue</h1>
  <p class="lead muted" data-i18n="report.lead">Follow the steps below to document a civic problem accurately and track every update.</p>
</div>
<div class="plain-block"><p data-i18n="report.independent"><strong>Namma Civic is an independent civic-tech platform, not a government service.</strong> Submitting a report here does not file an official complaint.</p></div>


<section class="report-guide plain-block" aria-labelledby="guide-heading">
  <h2 id="guide-heading" class="guide-title" data-i18n="report.guideTitle">How reporting works</h2>
  <ol class="guide-steps">
    <li><div><strong data-i18n="report.step1Title">Identify the issue</strong><p data-i18n="report.step1Text">Note what is broken, hazardous, or obstructed and where it sits.</p></div></li>
    <li><div><strong data-i18n="report.step2Title">Select its category</strong><p data-i18n="report.step2Text">Pick the Bengaluru civic category that best matches the issue.</p></div></li>
    <li><div><strong data-i18n="report.step3Title">Pin the location</strong><p data-i18n="report.step3Text">Use GPS, search an address, or drag the pin to the exact spot.</p></div></li>
    <li><div><strong data-i18n="report.step4Title">Add photos and details</strong><p data-i18n="report.step4Text">Attach optional photo evidence (EXIF GPS is stripped automatically).</p></div></li>
    <li><div><strong data-i18n="report.step5Title">Submit the report</strong><p data-i18n="report.step5Text">Receive a verified reference ID to track every update.</p></div></li>
  </ol>
</section>

<div id="report-gate"></div>
<form id="report-form" class="report-workflow" novalidate hidden>
  <div class="step-progress" id="step-progress" aria-label="Reporting progress">
    <span class="step-pill is-active" data-step-ind="1" data-i18n="report.pill1">1. Issue</span>
    <span class="step-pill" data-step-ind="2" data-i18n="report.pill2">2. Location</span>
    <span class="step-pill" data-step-ind="3" data-i18n="report.pill3">3. Evidence &amp; Submit</span>
  </div>

  <div class="plain-block form-step" data-step="1">
    <div class="step-header"><h2 data-i18n="report.stepAHeading">Identify the issue &amp; category</h2></div>
    <div class="field">
      <label for="f-category"><span data-i18n="report.categoryLabel">Category</span> <span aria-hidden="true">*</span></label>
      <div id="category-chips" class="category-chips" role="group" aria-label="Quick category selection"></div>
      <select id="f-category" name="category" required></select>
    </div>
    <div class="field">
      <div class="label-row"><label for="f-title"><span data-i18n="report.titleLabel">Short title</span> <span aria-hidden="true">*</span></label><span class="char-count" id="title-count">0 / 120</span></div>
      <input id="f-title" name="title" type="text" required maxlength="120" data-i18n-ph="report.titlePh" placeholder="e.g. Large pothole near Indiranagar 100ft Rd junction">
      <p class="hint" data-i18n="report.titleHint">Describe the problem concisely (3–120 characters).</p>
    </div>
    <div class="field">
      <div class="label-row"><label for="f-description"><span data-i18n="report.descLabel">Description</span> <span aria-hidden="true">*</span></label><span class="char-count" id="desc-count">0 / 2,000</span></div>
      <textarea id="f-description" name="description" rows="4" required maxlength="2000" data-i18n-ph="report.descPh" placeholder="What happened, exact landmark, how long it has been there, and any safety risk?"></textarea>
      <p class="hint" data-i18n="report.descHint">Minimum 10 characters, maximum 2,000 characters.</p>
    </div>
  </div>

  <fieldset class="plain-block form-step" data-step="2">
    <legend class="step-legend"><span data-i18n="report.stepBHeading">Pin the exact location</span> <span aria-hidden="true">*</span></legend>
    <div class="geo-toolbar">
      <button class="btn btn-primary btn-sm" type="button" id="geo-btn">
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>
        <span data-i18n="report.useLocation">Use My Current Location</span>
      </button>
      <button class="btn btn-secondary btn-sm" type="button" id="geo-retry-btn" hidden data-i18n="report.retryGps">Retry GPS</button>
      <button class="btn btn-secondary btn-sm" type="button" id="reset-map-btn" data-i18n="report.centreBengaluru">Centre on Bengaluru</button>
    </div>
    <p id="geo-status" class="hint geo-status" aria-live="polite" data-i18n="report.geoDefault">Location is detected only when you click “Use My Current Location”, or you can search or click the map.</p>

    <div class="field address-search-field">
      <label for="f-address" data-i18n="report.addressLabel">Address / locality</label>
      <div class="input-row">
        <input id="f-address" name="address" type="text" autocomplete="off" data-i18n-ph="report.addressPh" placeholder="e.g. 5th Cross, HSR Layout, Bengaluru 560102">
        <button class="btn btn-secondary btn-sm" type="button" id="geocode-btn" data-i18n="report.findOnMap">Find on map</button>
      </div>
      <p class="hint" data-i18n="report.addressHint">Enter an area or street in Bengaluru and press “Find on map”.</p>
    </div>

    <div id="report-map" class="map-box" role="region" aria-label="Interactive Bengaluru map — click or drag the pin to set the location"></div>
    <p class="muted map-note" id="report-tile-status" data-i18n="report.mapLoading">Loading map…</p>

    <div class="location-readout" id="location-readout" aria-live="polite">
      <div class="location-readout-main">
        <strong id="selected-address" data-i18n="report.noLocation">No location selected yet</strong>
        <span class="meta" id="selected-coords" data-i18n="report.noLocationHint">Click anywhere on the map, search an address, or use your current location.</span>
      </div>
      <button class="btn btn-secondary btn-sm" type="button" id="confirm-loc-btn" hidden data-i18n="report.confirmLocation">Confirm location</button>
    </div>
    <input type="hidden" id="f-lat" name="lat"><input type="hidden" id="f-lng" name="lng">

    <div id="nearby-panel" class="nearby-panel" hidden aria-live="polite">
      <div class="nearby-head">
        <strong data-i18n="report.nearbyTitle">Similar issues already reported nearby</strong>
        <span class="meta" data-i18n="report.nearbyText">Check before submitting — you can support an existing report instead of creating a duplicate.</span>
      </div>
      <ul id="nearby-list" class="nearby-list"></ul>
    </div>
  </fieldset>

  <div class="plain-block form-step" data-step="3">
    <div class="step-header"><h2 data-i18n="report.stepCHeading">Add photo evidence &amp; submit</h2></div>
    <div class="field">
      <label for="f-photo" data-i18n="report.photoLabel">Photo evidence (optional)</label>
      <div class="upload-zone" id="upload-zone">
        <input id="f-photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp">
        <p class="hint" data-i18n="report.photoHint">JPEG, PNG or WebP, up to 5 MB. Avoid faces, number plates, and private data. EXIF/GPS metadata is stripped server-side before storage.</p>
      </div>
      <div id="photo-preview-wrap" class="photo-preview-wrap" hidden>
        <img id="photo-preview" alt="Selected photo preview">
        <div class="photo-meta">
          <span id="photo-file-info" class="meta"></span>
          <button class="btn btn-secondary btn-sm" type="button" id="photo-remove-btn" data-i18n="report.removePhoto">Remove photo</button>
        </div>
      </div>
    </div>

    <div class="field"><label for="f-contact" data-i18n="report.contactLabel">How should staff contact you if they need more information?</label>
      <select id="f-contact" name="contactPreference"><option value="email" data-i18n="report.contactEmail">Email</option><option value="phone" data-i18n="report.contactPhone">Phone</option><option value="none" data-i18n="report.contactNone">No contact needed</option></select>
    </div>
    <div class="field checkbox"><input id="f-consent-contact" type="checkbox" required><label for="f-consent-contact"><span data-i18n="report.consentContact">I consent to my contact details being stored and used to manage this report.</span> <span aria-hidden="true">*</span></label></div>
    <div class="field checkbox"><input id="f-consent-map" type="checkbox"><label for="f-consent-map" data-i18n="report.consentMap">I consent to this report appearing on the public map (generalised location only, about 100–200 m, category and status only — no name, contact details, exact address, or photo).</label></div>

    <div id="upload-progress-wrap" class="progress-wrap" hidden>
      <div class="progress-label"><span id="upload-progress-text" data-i18n="report.submitting">Submitting report…</span><span id="upload-progress-pct">0%</span></div>
      <div class="progress-track"><div class="progress-fill" id="upload-progress-fill"></div></div>
    </div>
    <p class="form-error" id="report-error" role="alert" hidden></p>
    <button class="btn btn-primary" type="submit" id="submit-btn" data-i18n="report.submitBtn">Submit report</button>
  </div>
</form>
<div id="report-success" hidden></div>
</div></section>`, { leaflet: true, pageScripts: ['/js/report.js'] }));

app.get('/confirm', async (req, res) => {
  const ref = String(req.query.ref || '').trim().toUpperCase();
  const user = await currentUser(req);
  const rep = ref && user ? (await store.find('reports', x => x.ref === ref && x.userId === user.id))[0] : null;
  page(res, 'Report submitted', `<section class="section"><div class="container narrow">
  <h1 data-i18n="confirm.title">Report submitted</h1>
  <div class="plain-block">
    <p class="muted" data-i18n="confirm.refLabel">Your verified reference ID:</p>
    <p class="ref-id" id="ref-id">${esc(ref || '—')}</p>
    ${rep ? `<dl class="confirm-details">
      <div><dt data-i18n="confirm.category">Category</dt><dd>${esc(catLabel(rep.category))}</dd></div>
      <div><dt data-i18n="confirm.status">Status</dt><dd><span class="badge badge-${esc(rep.status)}">${esc(STATUSES[rep.status] || rep.status)}</span></dd></div>
      <div><dt data-i18n="confirm.location">Location</dt><dd>${esc(rep.address || `${rep.lat.toFixed(5)}, ${rep.lng.toFixed(5)}`)}</dd></div>
      <div><dt data-i18n="confirm.submitted">Submitted</dt><dd>${esc(fmtDate(rep.createdAt))}</dd></div>
    </dl>` : ''}
    <div class="cta-inline">
      <button class="btn btn-secondary" type="button" id="copy-ref" data-i18n="confirm.copy">Copy reference ID</button>
      ${ref ? `<a class="btn btn-primary" href="/track?ref=${encodeURIComponent(ref)}" data-i18n="confirm.track">Track this report</a>` : ''}
    </div>
    <p id="copy-msg" class="hint" aria-live="polite"></p>
  </div>
  <div class="plain-block">
    <h2 data-i18n="confirm.nextTitle">What happens next</h2>
    <p data-i18n="confirm.nextText">The platform team reviews your report and passes it to the relevant team where applicable. Follow every status update on your dashboard or by tracking this reference ID.</p>
  </div>
  ${DISCLAIMER}
  <p class="cta-inline"><a class="btn btn-secondary" href="/dashboard" data-i18n="confirm.myReports">Go to My Reports</a> <a class="btn btn-secondary" href="/report" data-i18n="confirm.another">Report another issue</a></p>
  </div></section>`, { pageScripts: ['/js/confirm.js'] });
});

app.get('/track', async (req, res) => page(res, 'Track a report', `<section class="section"><div class="container narrow">
<h1 data-i18n="track.heading">Track a report</h1>${DISCLAIMER}
<p data-i18n="track.intro">Sign in is required. Reports are shown only to the verified owner or authorised staff — a reference ID alone is not enough.</p>
<form id="track-form" class="plain-block" novalidate><div class="field"><label for="t-ref" data-i18n="track.refLabel">Reference ID</label>
<input id="t-ref" name="ref" type="text" required data-i18n-ph="track.refPh" placeholder="e.g. NC-2026-ABC123" autocomplete="off"></div>
<p class="form-error" id="track-error" role="alert" hidden></p>
<button class="btn btn-primary" type="submit" data-i18n="track.button">Track report</button></form>
<div id="track-result"></div></div></section>`, { pageScripts: ['/js/track.js'] }));

app.get('/dashboard', async (req, res) => page(res, 'My Reports', `<section class="section"><div class="container">
<div class="page-head-row"><div><h1 data-i18n="dashboard.heading">My Reports</h1><p class="muted" data-i18n="dashboard.intro">Only your own submitted reports are shown here.</p></div><a class="btn btn-primary" href="/report" data-i18n="nav.report">Report an issue</a></div>
<div id="dashboard-content"><p>Loading…</p></div>
<p class="muted"><a href="/profile" data-i18n="dashboard.profile">Profile &amp; privacy</a></p></div></section>`, { pageScripts: ['/js/dashboard.js'] }));

app.get('/profile', async (req, res) => page(res, 'Profile & privacy', `<section class="section"><div class="container narrow">
<h1 data-i18n="profile.title">Profile &amp; privacy</h1><div id="profile-content" class="plain-block"><p>Loading…</p></div>
<div class="plain-block"><h2 data-i18n="profile.deleteTitle">Account deletion</h2><p data-i18n="profile.deleteText">You can request deletion of your account and personal data. The request is recorded and handled by the super admin; audit-log entries are retained without unnecessary personal data.</p>
<button class="btn btn-danger" type="button" id="delete-request-btn" data-i18n="profile.deleteBtn">Request account deletion</button>
<p id="delete-msg" class="hint" aria-live="polite"></p></div></div></section>`, { pageScripts: ['/js/profile.js'] }));

app.get('/map', async (req, res) => page(res, 'Public Map', `<section class="section"><div class="container">
<div class="page-head-row"><div><h1 data-i18n="map.heading">Public Issue Map</h1><p class="muted" data-i18n="map.intro">Only reports the reporter consented to share and staff approved are shown, at a generalised location (about 100–200 m). No names, contact details, exact addresses, or photos are published.</p></div><a class="btn btn-primary" href="/report" data-i18n="nav.report">Report an issue</a></div>
<div id="map-filters" class="filters" hidden>
  <label><span data-i18n="map.search">Search</span> <input type="search" id="map-search" data-i18n-ph="map.searchPh" placeholder="Reference ID or summary"></label>
  <label><span data-i18n="map.category">Category</span> <select id="map-cat"><option value="" data-i18n="map.allCategories">All categories</option></select></label>
  <label><span data-i18n="map.status">Status</span> <select id="map-status"><option value="" data-i18n="map.allStatuses">All statuses</option></select></label>
  <label><span data-i18n="map.date">Date</span> <select id="map-date"><option value="" data-i18n="map.allDates">All dates</option><option value="7" data-i18n="map.last7">Last 7 days</option><option value="30" data-i18n="map.last30">Last 30 days</option></select></label>
  <button class="btn btn-secondary btn-sm" id="map-near-btn" type="button" data-i18n="map.nearMe">Near me</button>
  <button class="btn btn-secondary btn-sm" id="map-heat-toggle" type="button" aria-pressed="false" data-i18n="map.showDensity">Show density</button>
</div>
<div id="public-map" class="map-box map-tall" role="region" aria-label="Public issue map"></div>
<p class="muted map-note" id="map-tile-status" data-i18n="map.loading">Loading map…</p>
<div id="map-list" aria-live="polite"></div>
</div></section>`, { leaflet: true, pageScripts: ['/js/map.js'] }));

app.get('/issue/:ref', async (req, res) => {
  const ref = String(req.params.ref || '').trim().toUpperCase();
  page(res, `Issue ${ref}`, `<section class="section"><div class="container narrow">
  <p class="muted"><a href="/map" data-i18n="issue.back">Back to Public Map</a></p>
  <div id="public-issue-content" data-ref="${esc(ref)}"><p>Loading…</p></div>
  ${DISCLAIMER}
  </div></section>`, { pageScripts: ['/js/issue.js'] });
});

app.get('/analytics', async (req, res) => page(res, 'Analytics', `<section class="section"><div class="container">
<h1 data-i18n="analytics.title">Analytics</h1><p class="muted" data-i18n="analytics.intro">Based only on records stored in the database. No figures are invented.</p>
<div class="filters"><label><span data-i18n="analytics.from">From</span> <input type="date" id="an-from"></label><label><span data-i18n="analytics.to">To</span> <input type="date" id="an-to"></label>
<button class="btn btn-secondary" id="an-apply" type="button" data-i18n="analytics.apply">Apply</button></div>
<div id="analytics-content"><p>Loading…</p></div></div></section>`, { pageScripts: ['/js/analytics.js'] }));

app.get('/staff', async (req, res) => page(res, 'Staff Portal', `<section class="section"><div class="container wide">
<h1 data-i18n="staff.title">Staff Portal</h1><p class="muted" data-i18n="staff.intro">Separate, protected workspace. Not linked from public navigation.</p>
<div id="staff-gate"><p>Loading…</p></div>
<div id="staff-app" hidden>
<div class="staff-tabs" role="tablist" aria-label="Staff sections">
<button role="tab" aria-selected="true" data-tab="queue" data-i18n="staff.queue">Queue</button>
<button role="tab" aria-selected="false" data-tab="analytics" data-i18n="staff.analytics">Analytics</button>
<button role="tab" aria-selected="false" data-tab="audit" data-i18n="staff.audit">Audit log</button>
<button role="tab" aria-selected="false" data-tab="admin" data-i18n="staff.admin">Admin</button></div>
<section id="tab-queue" role="tabpanel"><div class="filters">
<label><span data-i18n="staff.search">Search</span> <input type="search" id="q-search" data-i18n-ph="staff.searchPh" placeholder="Reference, title, or description"></label>
<label><span data-i18n="staff.category">Category</span> <select id="q-cat"><option value="">All</option></select></label>
<label><span data-i18n="staff.status">Status</span> <select id="q-status"><option value="">All</option></select></label>
<label><span data-i18n="staff.sort">Sort</span> <select id="q-sort"><option value="newest" data-i18n="staff.newest">Newest first</option><option value="oldest" data-i18n="staff.oldest">Oldest first</option></select></label>
<button class="btn btn-secondary" id="q-apply" type="button" data-i18n="staff.applyFilters">Apply filters</button>
<button class="btn btn-secondary" id="q-export" type="button" data-i18n="staff.exportCsv">Export CSV</button></div>
<div id="queue-list"></div><div id="queue-pager"></div>
<div id="report-detail"></div></section>
<section id="tab-analytics" role="tabpanel" hidden><div id="staff-analytics"></div></section>
<section id="tab-audit" role="tabpanel" hidden><div id="audit-list"></div></section>
<section id="tab-admin" role="tabpanel" hidden>
<h2 data-i18n="staff.inviteTitle">Invite staff</h2><form id="invite-form" novalidate>
<div class="field"><label for="inv-email" data-i18n="staff.inviteEmail">Email</label><input id="inv-email" type="email" required></div>
<div class="field"><label for="inv-role" data-i18n="staff.inviteRole">Role</label><select id="inv-role"><option value="reviewer" data-i18n="staff.role.reviewer">Complaint reviewer / case officer</option><option value="department_admin" data-i18n="staff.role.department_admin">Department administrator</option><option value="auditor" data-i18n="staff.role.auditor">Read-only auditor</option><option value="super_admin" data-i18n="staff.role.super_admin">Super administrator</option></select></div>
<p class="form-error" id="inv-error" role="alert" hidden></p><button class="btn btn-primary" type="submit" data-i18n="staff.sendInvite">Send invite</button></form>
<p class="hint" data-i18n="staff.inviteHint">The invitee registers with this email and the invite code shown after creation; their role is applied server-side. Super-admin invites require a super admin.</p>
<div id="invite-result"></div>
<h2 data-i18n="staff.usersTitle">Staff users</h2><div id="staff-users"></div>
<h2 data-i18n="staff.deletionsTitle">Deletion requests</h2><div id="deletion-list"></div>
<h2 data-i18n="staff.backendTitle">Backend status</h2><p id="backend-status"></p></section>
</div></div></section>`, { pageScripts: ['/js/staff.js'] }));

// ---------- public API ----------
app.get('/api/health', async (req, res) => res.json({ ok: true, backend: store.mode(), time: new Date().toISOString() }));
app.get('/api/public/config', async (req, res) => res.json({ productName: appConfig.productName, categories, backend: store.mode(), firebaseConfigured: store.firebaseConfigured(), cartoApiKey: (process.env.CARTO_API_KEY || '').trim() || null })); // key reaches the browser by design: Leaflet requests tiles client-side. CARTO basemap keys are client-side keys (free, 5M tiles/month); never put a key here that unlocks other services.
app.get('/api/public/stats', async (req, res) => {
  const reports = await store.all('reports');
  const pub = reports.filter(r => r.consentMap && r.mapApproved);
  res.json({ total: reports.length, inProgress: reports.filter(r => ['under_review', 'assigned', 'in_progress'].includes(r.status)).length, resolved: reports.filter(r => r.status === 'resolved').length, publicOnMap: pub.length });
});
function publicMapEntry(r, userId, distMetres = null) {
  const g = generalisedLocation(r.lat, r.lng, appConfig.map.generalisationMetres || 150);
  const supporters = Array.isArray(r.supporterIds) ? r.supporterIds : [];
  return {
    ref: r.ref,
    category: r.category,
    categoryLabel: catLabel(r.category),
    status: r.status,
    statusLabel: STATUSES[r.status] || r.status,
    lat: g.lat,
    lng: g.lng,
    approxMetres: g.approxMetres,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    summary: r.publicSummary || '',
    supportersCount: supporters.length,
    supportedByMe: userId ? supporters.includes(userId) : false,
    ...(distMetres !== null ? { distanceMetres: Math.round(distMetres / 50) * 50 } : {})
  };
}
app.get('/api/public/map', async (req, res) => {
  const { category, status, search, days, lat, lng, radius } = req.query;
  // Optional identity only (supportedByMe): a store error must not break
  // this public endpoint — treat the visitor as anonymous instead.
  const user = await currentUser(req).catch(() => null);
  const userId = user ? user.id : null;
  let rows = (await store.all('reports')).filter(r => r.consentMap && r.mapApproved && r.lat != null);
  if (category) rows = rows.filter(r => r.category === category);
  if (status) rows = rows.filter(r => r.status === status);
  if (days && Number.isFinite(Number(days))) {
    const cutoff = new Date(Date.now() - Math.max(1, Math.min(365, Number(days))) * 86400000).toISOString();
    rows = rows.filter(r => r.createdAt >= cutoff);
  }
  if (search) {
    const q = String(search).trim().toLowerCase();
    rows = rows.filter(r =>
      r.ref.toLowerCase().includes(q) ||
      catLabel(r.category).toLowerCase().includes(q) ||
      String(r.publicSummary || '').toLowerCase().includes(q)
    );
  }
  const refLat = parseFloat(lat), refLng = parseFloat(lng);
  const hasNear = Number.isFinite(refLat) && Number.isFinite(refLng);
  const maxR = Math.min(20000, Math.max(200, parseInt(radius, 10) || 3000));
  if (hasNear) {
    rows = rows
      .map(r => ({ r, d: haversineMetres(refLat, refLng, r.lat, r.lng) }))
      .filter(x => x.d <= maxR)
      .sort((a, b) => a.d - b.d);
    return res.json(rows.map(x => publicMapEntry(x.r, userId, x.d)));
  }
  rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(rows.map(r => publicMapEntry(r, userId)));
});
app.get('/api/public/reports/:ref', async (req, res) => {
  const r = (await store.find('reports', x => x.ref === req.params.ref.toUpperCase()))[0];
  if (!r || !r.consentMap || !r.mapApproved) return res.status(404).json({ error: 'Public report not found.' });
  // Optional identity only (supportedByMe): fail soft to anonymous.
  const user = await currentUser(req).catch(() => null);
  const base = publicMapEntry(r, user ? user.id : null);
  const safeTimeline = (r.timeline || []).map(t => ({
    at: t.at,
    status: t.status,
    statusLabel: STATUSES[t.status] || t.status,
    note: String(t.note || '').startsWith('Reporter replied:') ? 'Reporter provided additional details.' : (t.note || ''),
    source: t.source || 'platform team'
  }));
  res.json({ ...base, timeline: safeTimeline });
});
app.get('/api/analytics', async (req, res) => {
  const { from, to } = req.query;
  let rows = await store.all('reports');
  if (from) rows = rows.filter(r => r.createdAt >= from);
  if (to) rows = rows.filter(r => r.createdAt <= to + 'T23:59:59.999Z');
  const byCategory = {}, byStatus = {};
  rows.forEach(r => { byCategory[r.category] = (byCategory[r.category] || 0) + 1; byStatus[r.status] = (byStatus[r.status] || 0) + 1; });
  const resolved = rows.filter(r => r.status === 'resolved' && r.resolvedAt);
  const durations = resolved.map(r => (new Date(r.resolvedAt) - new Date(r.createdAt)) / 86400000);
  const avgDays = durations.length ? +(durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(1) : null;
  const months = {};
  rows.forEach(r => { const m = r.createdAt.slice(0, 7); months[m] = (months[m] || 0) + 1; });
  res.json({ recordCount: rows.length, from: from || null, to: to || null, byCategory, byStatus, trendByMonth: months, resolution: { count: resolved.length, averageDays: avgDays, note: durations.length < 5 ? 'Resolution duration is shown only where valid timestamps exist; with fewer than 5 resolved reports no average is treated as meaningful.' : null }, limitations: 'Counts use only records stored in the database. No rates are shown on insufficient data.' });
});
app.get('/api/geocode', geoLimiter, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 3) return res.status(400).json({ error: 'Enter at least 3 characters.' });
  try {
    const url = `${appConfig.geocoder.baseUrl || 'https://nominatim.openstreetmap.org/search'}?format=json&limit=1&q=${encodeURIComponent(q + ', Bengaluru, Karnataka')}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'NammaCivic/1.0 (civic issue reporting)', Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return res.status(502).json({ error: 'Geocoding service unavailable. You can still set the location by clicking the map.' });
    const data = await r.json();
    if (!data.length) return res.json({ found: false });
    res.json({ found: true, lat: +data[0].lat, lng: +data[0].lon, displayName: data[0].display_name });
  } catch { res.status(502).json({ error: 'Geocoding service unavailable. You can still set the location by clicking the map.' }); }
});
app.get('/api/reverse-geocode', geoLimiter, async (req, res) => {
  const la = parseFloat(req.query.lat), ln = parseFloat(req.query.lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln) || la < 12.6 || la > 13.5 || ln < 77.2 || ln > 78.0) {
    return res.status(400).json({ error: 'Coordinates are outside Bengaluru bounds.' });
  }
  try {
    const searchBase = appConfig.geocoder.baseUrl || 'https://nominatim.openstreetmap.org/search';
    const revBase = searchBase.replace(/\/search\/?$/, '/reverse');
    const url = `${revBase}?format=jsonv2&lat=${encodeURIComponent(la)}&lon=${encodeURIComponent(ln)}&zoom=18&addressdetails=1`;
    const r = await fetch(url, { headers: { 'User-Agent': 'NammaCivic/1.0 (civic issue reporting)', Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return res.json({ found: false });
    const data = await r.json();
    if (!data || !data.display_name) return res.json({ found: false });
    const addr = data.address || {};
    const shortParts = [addr.road || addr.pedestrian || addr.footway, addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district, addr.postcode].filter(Boolean);
    res.json({
      found: true,
      displayName: data.display_name,
      shortAddress: shortParts.length ? shortParts.join(', ') : data.display_name,
      road: addr.road || '',
      locality: addr.suburb || addr.neighbourhood || addr.city_district || ''
    });
  } catch {
    res.json({ found: false });
  }
});

// ---------- auth API ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
app.post('/api/auth/register', authLimiter, sameOrigin, async (req, res) => {
  const { name, email, phone, password, consent } = req.body || {};
  if (!name || String(name).trim().length < 2) return res.status(400).json({ error: 'Enter your full name.' });
  if (!EMAIL_RE.test(String(email || ''))) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (!consent) return res.status(400).json({ error: 'Consent is required to create an account.' });
  if (phone && !/^\+?[0-9\s\-()]{7,16}$/.test(String(phone))) return res.status(400).json({ error: 'Enter a valid phone number.' });
  const normalizedEmail = String(email).toLowerCase();
  const existing = (await store.find('users', u => u.email.toLowerCase() === normalizedEmail))[0];
  if (existing) return res.status(409).json({ error: 'An account with this email already exists.' });
  if (!isSupabaseConfigured() || !otp.isOtpConfigured()) {
    return res.status(503).json({ error: 'Email verification is not configured yet. Contact the administrator.' });
  }
  // Create the Supabase Auth user first (password authority). If a Supabase
  // user already exists for this email (created outside the app), verify the
  // given password against it and link instead of failing outright.
  let supabaseUserId = null;
  const created = await supabaseCreateUser(normalizedEmail, String(password), String(name).trim());
  if (created.error) {
    if (created.error.code === 'email_exists') {
      const signIn = await supabaseSignIn(normalizedEmail, String(password));
      if (signIn.error && signIn.error.code === 'supabase_unavailable') return res.status(503).json({ error: 'Account creation is unavailable right now. Try again in a minute.' });
      if (signIn.error) return res.status(409).json({ error: 'An account with this email already exists.' });
      supabaseUserId = signIn.user.id;
    } else {
      console.error('[auth] Supabase user creation failed:', created.error.code);
      return res.status(503).json({ error: 'Account creation is unavailable right now. Try again in a minute.' });
    }
  } else {
    supabaseUserId = created.user.id;
  }
  const invite = (await store.find('invites', i => i.email.toLowerCase() === normalizedEmail && !i.used))[0];
  // No local password hash is stored for new accounts: Supabase Auth is the
  // only password authority. emailVerified stays false until the Gmail OTP
  // succeeds — no session is issued before that.
  const user = { id: newId('user'), name: String(name).trim(), email: normalizedEmail, phone: phone || '', passwordHash: null, supabaseId: supabaseUserId, emailVerified: false, emailVerifiedAt: null, role: null, consentGivenAt: new Date().toISOString(), createdAt: new Date().toISOString() };
  if (invite) { user.role = invite.role; invite.used = true; await store.update('invites', invite.id, { used: true, usedBy: user.id }); }
  await store.insert('users', user);
  await audit(user, 'user_registered', null, `Account created for ${normalizedEmail} (email verification pending)`);
  const step = await startOtpStep(res, user, supabaseUserId, 'register');
  if (step.error) {
    const mapped = mapOtpError(step.error);
    return res.status(mapped.status).json({ ok: false, step: 'otp_required', challengeId: null, user: publicUser(user), error: mapped.body.error });
  }
  if (step.otpDeliveryFailed) {
    return res.status(502).json({ ok: false, step: 'otp_required', challengeId: null, otpDeliveryFailed: true, user: publicUser(user), error: 'The verification email could not be sent. Try again in a minute.' });
  }
  res.status(201).json({ ok: true, step: 'otp_required', challengeId: step.challengeId, user: publicUser(user) });
});
app.post('/api/auth/login', authLimiter, sameOrigin, async (req, res) => {
  const { email, password } = req.body || {};
  if (!EMAIL_RE.test(String(email || '')) || !password) return res.status(401).json({ error: 'Email or password is incorrect.' });
  const normalizedEmail = String(email).toLowerCase();
  if (!isSupabaseConfigured() || !otp.isOtpConfigured()) {
    return res.status(503).json({ error: 'Email verification is not configured yet. Contact the administrator.' });
  }
  const localUser = (await store.find('users', u => u.email.toLowerCase() === normalizedEmail))[0];
  let supabaseUserId = localUser && localUser.supabaseId ? localUser.supabaseId : null;
  let supabaseUser = null;
  // Step 1 — password validation through Supabase Auth. Supabase tokens are
  // discarded immediately; they are never stored or returned to the browser.
  if (localUser && !supabaseUserId && localUser.passwordHash) {
    // Legacy local-only account (created before two-step auth): verify the
    // local scrypt hash, then migrate the account to Supabase Auth with the
    // password just supplied. The local hash is removed after migration so
    // Supabase is the single password authority.
    if (!verifyPassword(String(password), localUser.passwordHash)) return res.status(401).json({ error: 'Email or password is incorrect.' });
    const created = await supabaseCreateUser(normalizedEmail, String(password), localUser.name);
    if (created.error && created.error.code === 'email_exists') {
      const signIn = await supabaseSignIn(normalizedEmail, String(password));
      if (signIn.error && signIn.error.code === 'supabase_unavailable') return res.status(503).json({ error: 'Sign-in is unavailable right now. Try again in a minute.' });
      if (signIn.error) return res.status(401).json({ error: 'Email or password is incorrect.' });
      supabaseUserId = signIn.user.id; supabaseUser = signIn.user;
    } else if (created.error) {
      console.error('[auth] Supabase migration failed:', created.error.code);
      return res.status(503).json({ error: 'Sign-in is unavailable right now. Try again in a minute.' });
    } else {
      supabaseUserId = created.user.id; supabaseUser = created.user;
    }
    await store.update('users', localUser.id, { supabaseId: supabaseUserId, passwordHash: null });
  } else {
    const signIn = await supabaseSignIn(normalizedEmail, String(password));
    if (signIn.error && signIn.error.code === 'supabase_unavailable') return res.status(503).json({ error: 'Sign-in is unavailable right now. Try again in a minute.' });
    if (signIn.error) return res.status(401).json({ error: 'Email or password is incorrect.' });
    supabaseUserId = signIn.user.id; supabaseUser = signIn.user;
  }
  // The password is valid, but NO session is issued yet. Resolve (or create)
  // the local profile, then require the Gmail OTP (step 2).
  let user = localUser;
  if (!user) {
    const metaName = (supabaseUser && supabaseUser.user_metadata && supabaseUser.user_metadata.name) || '';
    user = { id: newId('user'), name: metaName, email: normalizedEmail, phone: '', passwordHash: null, supabaseId: supabaseUserId, emailVerified: false, emailVerifiedAt: null, role: null, consentGivenAt: new Date().toISOString(), createdAt: new Date().toISOString() };
    await store.insert('users', user);
  } else if (!user.supabaseId) {
    await store.update('users', user.id, { supabaseId: supabaseUserId });
    user = await store.get('users', user.id);
  }
  // Users who never finished registration verify under the 'register'
  // purpose; verified users under 'login'. Either way the OTP must pass.
  const purpose = user.emailVerified ? 'login' : 'register';
  const step = await startOtpStep(res, user, supabaseUserId, purpose);
  if (step.error) {
    const mapped = mapOtpError(step.error);
    return res.status(mapped.status).json({ ok: false, step: 'otp_required', challengeId: null, user: publicUser(user), error: mapped.body.error });
  }
  if (step.otpDeliveryFailed) {
    return res.status(502).json({ ok: false, step: 'otp_required', challengeId: null, otpDeliveryFailed: true, user: publicUser(user), error: 'The verification email could not be sent. Try again in a minute.' });
  }
  res.json({ ok: true, step: 'otp_required', challengeId: step.challengeId, user: publicUser(user) });
});
app.post('/api/auth/logout', async (req, res) => {
  // JWT sessions are stateless: nothing server-side to delete — clearing
  // the cookie is the whole logout.
  clearPendingCookie(res);
  res.clearCookie('nc_session', { path: '/' }); res.json({ ok: true });
});
// OTP endpoints -------------------------------------------------------------
// Step 2 of sign-in/registration: verify the code that was emailed.
// The pending cookie (set after the password step) must be present and must
// match the challenge id, so the code can only be verified in the browser
// that passed step 1. No session exists before this succeeds.
app.post('/api/auth/otp/request', otpLimiter, sameOrigin, async (req, res) => {
  const pending = readPendingCookie(req);
  if (!pending || !pending.email || !pending.purpose || !pending.localUserId) {
    return res.status(401).json({ error: 'Your verification session expired. Sign in again.' });
  }
  try {
    const result = await otp.requestOtp({ email: pending.email, purpose: pending.purpose });
    setPendingCookie(res, { email: pending.email, supabaseUserId: pending.supabaseUserId || null, localUserId: pending.localUserId, purpose: pending.purpose, challengeId: result.challengeId });
    return res.json({ ok: true, challengeId: result.challengeId });
  } catch (err) {
    const mapped = mapOtpError(err);
    return res.status(mapped.status).json({ error: mapped.body.error, ...(err && err.retryAfterMs ? { retryAfterMs: err.retryAfterMs } : {}) });
  }
});
app.post('/api/auth/otp/verify', otpLimiter, sameOrigin, async (req, res) => {
  const { challengeId, code } = req.body || {};
  const pending = readPendingCookie(req);
  if (!pending || !pending.email || !pending.purpose || !pending.localUserId) {
    return res.status(401).json({ error: 'Your verification session expired. Sign in again.' });
  }
  if (!challengeId || pending.challengeId !== challengeId) {
    return res.status(400).json({ error: 'This code is no longer valid. Request a new one.' });
  }
  let result;
  try {
    result = await otp.verifyOtp({ challengeId, purpose: pending.purpose, code });
  } catch (err) {
    const mapped = mapOtpError(err);
    return res.status(mapped.status).json({ error: mapped.body.error });
  }
  if (result.status === 'incorrect') return res.status(400).json({ error: 'Incorrect code. Check the email and try again.', attemptsLeft: result.attemptsLeft });
  if (result.status === 'expired') return res.status(410).json({ error: 'This code has expired. Request a new one.' });
  if (result.status === 'too_many_attempts') return res.status(429).json({ error: 'Too many incorrect attempts. Request a new code.' });
  if (result.status !== 'ok') return res.status(400).json({ error: 'This code is no longer valid. Request a new one.' });
  // Success — the challenge is atomically consumed (it cannot be replayed).
  const user = await store.get('users', pending.localUserId);
  if (!user || user.email.toLowerCase() !== String(pending.email).toLowerCase()) {
    return res.status(401).json({ error: 'Your verification session expired. Sign in again.' });
  }
  if (pending.purpose === 'register' && !user.emailVerified) {
    await store.update('users', user.id, { emailVerified: true, emailVerifiedAt: new Date().toISOString() });
    await audit(user, 'email_verified', null, `Email verified for ${user.email}`);
  }
  const fresh = await store.get('users', user.id);
  clearPendingCookie(res);
  try {
    createSession(res, fresh);
  } catch {
    // SESSION_SECRET is not configured: fail closed, never issue a session.
    return res.status(503).json({ error: 'Sign-in is unavailable right now. Try again in a minute.' });
  }
  await audit(fresh, 'otp_verified', null, `Two-step sign-in completed (${pending.purpose})`);
  res.json({ ok: true, user: publicUser(fresh) });
});
// Forgot password — real OTP-based reset (no longer a stub).
// The response is IDENTICAL whether or not an account exists, so the
// endpoint cannot be used to enumerate registered emails. An OTP is sent
// only when an account actually exists.
app.post('/api/auth/forgot', authLimiter, sameOrigin, async (req, res) => {
  const { email } = req.body || {};
  const normalizedEmail = String(email || '').trim().toLowerCase();
  // The response is IDENTICAL whether or not an account exists, so the
  // endpoint cannot be used to enumerate registered emails. An OTP is sent
  // only when an account actually exists; otherwise the challengeId is a
  // random value that can never verify (the pending cookie holds null).
  const generic = challengeId => ({ ok: true, message: 'If an account exists for that email, a verification code has been sent. It is valid for 10 minutes.', challengeId });
  const localUser = EMAIL_RE.test(normalizedEmail) ? (await store.find('users', u => u.email.toLowerCase() === normalizedEmail))[0] : null;
  if (!localUser || !isSupabaseConfigured() || !otp.isOtpConfigured()) {
    // No account (or auth not configured): same response, no cookie that
    // could distinguish the case. A pending cookie with a null challenge
    // keeps the observable response identical.
    setPendingCookie(res, { email: normalizedEmail, supabaseUserId: null, localUserId: null, purpose: 'reset', challengeId: null });
    return res.json(generic(crypto.randomUUID()));
  }
  try {
    const result = await otp.requestOtp({ email: normalizedEmail, purpose: 'reset' });
    setPendingCookie(res, { email: normalizedEmail, supabaseUserId: localUser.supabaseId || null, localUserId: localUser.id, purpose: 'reset', challengeId: result.challengeId });
    return res.json(generic(result.challengeId));
  } catch {
    setPendingCookie(res, { email: normalizedEmail, supabaseUserId: localUser.supabaseId || null, localUserId: localUser.id, purpose: 'reset', challengeId: null });
    return res.json(generic(crypto.randomUUID()));
  }
});
// Reset step 2 — verify the reset OTP. On success the pending cookie is
// replaced with a reset-verified token (10 min) that authorises the password
// change in /api/auth/reset. The OTP challenge itself is consumed here.
app.post('/api/auth/reset/verify', otpLimiter, sameOrigin, async (req, res) => {
  const { challengeId, code } = req.body || {};
  const pending = readPendingCookie(req);
  if (!pending || pending.purpose !== 'reset' || !pending.localUserId) {
    return res.status(401).json({ error: 'Your reset session expired. Request a new code.' });
  }
  if (!challengeId || pending.challengeId !== challengeId) {
    return res.status(400).json({ error: 'This code is no longer valid. Request a new one.' });
  }
  let result;
  try {
    result = await otp.verifyOtp({ challengeId, purpose: 'reset', code });
  } catch (err) {
    const mapped = mapOtpError(err);
    return res.status(mapped.status).json({ error: mapped.body.error });
  }
  if (result.status === 'incorrect') return res.status(400).json({ error: 'Incorrect code. Check the email and try again.', attemptsLeft: result.attemptsLeft });
  if (result.status === 'expired') return res.status(410).json({ error: 'This code has expired. Request a new one.' });
  if (result.status === 'too_many_attempts') return res.status(429).json({ error: 'Too many incorrect attempts. Request a new code.' });
  if (result.status !== 'ok') return res.status(400).json({ error: 'This code is no longer valid. Request a new one.' });
  const user = await store.get('users', pending.localUserId);
  if (!user) return res.status(401).json({ error: 'Your reset session expired. Request a new code.' });
  // Authorise the password change: a fresh pending token flagged resetVerified.
  setPendingCookie(res, { email: user.email, supabaseUserId: pending.supabaseUserId || null, localUserId: user.id, purpose: 'reset', challengeId: null, resetVerified: true });
  res.json({ ok: true, step: 'reset_password' });
});
// Reset step 3 — set the new password. Requires the reset-verified token.
app.post('/api/auth/reset', authLimiter, sameOrigin, async (req, res) => {
  const { password } = req.body || {};
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const pending = readPendingCookie(req);
  if (!pending || pending.purpose !== 'reset' || !pending.resetVerified || !pending.localUserId) {
    return res.status(401).json({ error: 'Your reset session expired. Request a new code.' });
  }
  const user = await store.get('users', pending.localUserId);
  if (!user) return res.status(401).json({ error: 'Your reset session expired. Request a new code.' });
  if (!isSupabaseConfigured()) return res.status(503).json({ error: 'Password reset is unavailable right now. Try again later.' });
  const admin = getAdminClient();
  let supabaseUserId = user.supabaseId || pending.supabaseUserId;
  if (supabaseUserId) {
    let updateError = null;
    try {
      const result = await admin.auth.admin.updateUserById(supabaseUserId, { password: String(password) });
      updateError = result.error;
    } catch {
      updateError = { code: 'supabase_unavailable' };
    }
    if (updateError) {
      console.error('[auth] Supabase password update failed:', updateError.code);
      return res.status(503).json({ error: 'Password reset is unavailable right now. Try again later.' });
    }
  } else {
    // Legacy local-only account: create its Supabase user with the new password.
    const created = await supabaseCreateUser(user.email, String(password), user.name);
    if (created.error) {
      console.error('[auth] Supabase user creation failed during reset:', created.error.code);
      return res.status(503).json({ error: 'Password reset is unavailable right now. Try again later.' });
    }
    supabaseUserId = created.user.id;
  }
  await store.update('users', user.id, { supabaseId: supabaseUserId, passwordHash: null, emailVerified: true, emailVerifiedAt: new Date().toISOString() });
  await invalidateUserSessions(user.id); // every existing session is invalidated
  clearPendingCookie(res);
  await audit(user, 'password_reset', null, `Password reset for ${user.email}`);
  res.json({ ok: true, message: 'Password updated. Sign in with your new password.' });
});
app.get('/api/auth/me', async (req, res) => { const u = await currentUser(req); if (!u) return res.status(401).json({ error: 'Not signed in.' }); res.json({ user: publicUser(u) }); });
app.patch('/api/auth/profile', requireAuth, async (req, res) => {
  const { name, phone } = req.body || {};
  if (name && String(name).trim().length < 2) return res.status(400).json({ error: 'Enter your full name.' });
  if (phone && !/^\+?[0-9\s\-()]{7,16}$/.test(String(phone))) return res.status(400).json({ error: 'Enter a valid phone number.' });
  const updated = await store.update('users', req.user.id, { ...(name ? { name: String(name).trim() } : {}), ...(phone !== undefined ? { phone: String(phone) } : {}) });
  res.json({ user: publicUser(updated) });
});
app.post('/api/auth/deletion-request', requireAuth, async (req, res) => {
  const r = await store.insert('deletionRequests', { id: newId('del'), userId: req.user.id, email: req.user.email, at: new Date().toISOString(), status: 'pending' });
  await audit(req.user, 'deletion_requested', null, 'Citizen requested account deletion');
  res.status(201).json({ ok: true, id: r.id });
});
function publicUser(u) { return { id: u.id, name: u.name, email: u.email, phone: u.phone || '', role: u.role || null, emailVerified: !!u.emailVerified, createdAt: u.createdAt }; }

// ---------- reports API ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
function sniffMime(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (buf.length > 12 && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function citizenReport(r, isOwner, userId = null) {
  // Internal notes are NEVER included in citizen-facing responses.
  const supporters = Array.isArray(r.supporterIds) ? r.supporterIds : [];
  const base = { ref: r.ref, category: r.category, categoryLabel: catLabel(r.category), title: r.title, description: r.description, status: r.status, statusLabel: STATUSES[r.status], statusReason: r.statusReason || '', address: r.address || '', lat: r.lat, lng: r.lng, createdAt: r.createdAt, updatedAt: r.updatedAt, resolvedAt: r.resolvedAt || null, timeline: r.timeline || [], hasPhoto: !!r.photoPath, publicSummary: r.publicSummary || '', consentMap: !!r.consentMap, mapApproved: !!r.mapApproved, escalated: !!r.escalated, duplicateOf: r.duplicateOf || null, source: r.source || 'platform team', supportersCount: supporters.length, supportedByMe: userId ? supporters.includes(userId) : false };
  return base;
}
app.post('/api/reports', requireAuth, submitLimiter, upload.single('photo'), async (req, res) => {
  try {
    const { category, title, description, address, lat, lng, contactPreference, consentContact, consentMap } = req.body || {};
    if (!categories.some(c => c.id === category)) return res.status(400).json({ error: 'Choose a valid category.' });
    if (!title || String(title).trim().length < 3 || String(title).length > 120) return res.status(400).json({ error: 'Title must be 3–120 characters.' });
    if (!description || String(description).trim().length < 10 || String(description).length > 2000) return res.status(400).json({ error: 'Description must be 10–2,000 characters.' });
    if (consentContact !== 'true' && consentContact !== true) return res.status(400).json({ error: 'Contact consent is required.' });
    const la = parseFloat(lat), ln = parseFloat(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln) || la < 12.7 || la > 13.4 || ln < 77.3 || ln > 77.9) return res.status(400).json({ error: 'Choose a location in Bengaluru on the map.' });
    if (!['email', 'phone', 'none'].includes(contactPreference)) return res.status(400).json({ error: 'Choose a contact preference.' });
    const today = new Date().toISOString().slice(0, 10);
    const todays = await store.find('reports', r => r.userId === req.user.id && r.createdAt.slice(0, 10) === today);
    if (todays.length >= (appConfig.limits.maxReportsPerUserPerDay || 10)) return res.status(429).json({ error: 'Daily report limit reached. Please try again tomorrow.' });
    let photoPath = null;
    if (req.file) {
      const sniffed = sniffMime(req.file.buffer);
      if (!sniffed || !appConfig.limits.allowedPhotoMime.includes(sniffed)) return res.status(400).json({ error: 'Photo must be a JPEG, PNG, or WebP image.' });
      const { buffer } = await stripMetadata(req.file.buffer, sniffed);
      try {
        photoPath = await storage.uploadPhoto(buffer, sniffed);
      } catch (e) {
        console.error('[upload] photo storage failed:', (e && e.message) || e);
        return res.status(502).json({ error: 'Photo storage is unavailable right now. Try again in a minute, or submit without a photo.' });
      }
    }
    const ref = newReferenceId();
    const now = new Date().toISOString();
    const report = { id: newId('rep'), ref, userId: req.user.id, category, title: String(title).trim(), description: String(description).trim(), address: String(address || '').slice(0, 300), lat: la, lng: ln, contactPreference, consentContact: true, consentMap: consentMap === 'true' || consentMap === true, mapApproved: false, status: 'submitted', statusReason: '', photoPath, timeline: [{ at: now, status: 'submitted', note: 'Report submitted.', source: 'platform team' }], internalNotes: [], supporterIds: [], escalated: false, duplicateOf: null, publicSummary: '', source: 'platform team', createdAt: now, updatedAt: now, resolvedAt: null };
    await store.insert('reports', report);
    await audit(req.user, 'report_submitted', report.id, `Report ${ref} submitted`);
    res.status(201).json({ ok: true, ref, report: citizenReport(report, true, req.user.id) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not save the report. Your form entries are preserved — please try again.' }); }
});
app.get('/api/reports/nearby', async (req, res) => {
  const la = parseFloat(req.query.lat), ln = parseFloat(req.query.lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return res.status(400).json({ error: 'Valid lat and lng are required.' });
  const cat = String(req.query.category || '').trim();
  const maxMetres = Math.min(1500, Math.max(100, parseInt(req.query.radius, 10) || 350));
  // Optional identity only: fail soft to anonymous.
  const user = await currentUser(req).catch(() => null);
  const userId = user ? user.id : null;
  const closedSet = new Set(['closed', 'rejected', 'duplicate']);
  const matches = (await store.all('reports'))
    .filter(r => r.lat != null && r.lng != null && !closedSet.has(r.status))
    .filter(r => !cat || r.category === cat)
    .filter(r => (r.consentMap && r.mapApproved) || (userId && r.userId === userId))
    .map(r => ({ r, dist: haversineMetres(la, ln, r.lat, r.lng) }))
    .filter(x => x.dist <= maxMetres)
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 5)
    .map(({ r, dist }) => {
      const isOwn = !!(userId && r.userId === userId);
      const supporters = Array.isArray(r.supporterIds) ? r.supporterIds : [];
      return {
        ref: r.ref,
        category: r.category,
        categoryLabel: catLabel(r.category),
        status: r.status,
        statusLabel: STATUSES[r.status] || r.status,
        summary: isOwn ? r.title : (r.publicSummary || catLabel(r.category)),
        distanceMetres: Math.max(50, Math.round(dist / 50) * 50),
        supportersCount: supporters.length,
        supportedByMe: userId ? supporters.includes(userId) : false,
        canSupport: !!(r.consentMap && r.mapApproved),
        isOwn,
        createdAt: r.createdAt
      };
    });
  res.json(matches);
});
app.get('/api/reports/mine', requireAuth, async (req, res) => {
  const rows = (await store.find('reports', r => r.userId === req.user.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(rows.map(r => citizenReport(r, true, req.user.id)));
});
app.get('/api/reports/:ref', trackLimiter, requireAuth, async (req, res) => {
  const r = (await store.find('reports', x => x.ref === req.params.ref.toUpperCase()))[0];
  if (!r) return res.status(404).json({ error: 'No report found with that reference ID.' });
  const isStaff = req.user.role && STAFF_ROLES.includes(req.user.role);
  if (r.userId !== req.user.id && !isStaff) return res.status(403).json({ error: 'This report belongs to another account.' });
  res.json(citizenReport(r, true, req.user.id));
});
app.post('/api/reports/:ref/support', requireAuth, async (req, res) => {
  const r = (await store.find('reports', x => x.ref === req.params.ref.toUpperCase()))[0];
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const isPublic = !!(r.consentMap && r.mapApproved);
  if (!isPublic && r.userId !== req.user.id) return res.status(403).json({ error: 'This report cannot be supported publicly.' });
  const supporters = Array.isArray(r.supporterIds) ? [...r.supporterIds] : [];
  const idx = supporters.indexOf(req.user.id);
  let supportedByMe;
  if (idx >= 0) {
    supporters.splice(idx, 1);
    supportedByMe = false;
  } else {
    supporters.push(req.user.id);
    supportedByMe = true;
  }
  await store.update('reports', r.id, { supporterIds: supporters });
  await audit(req.user, supportedByMe ? 'report_supported' : 'report_support_removed', r.id, `Support count=${supporters.length}`);
  res.json({ ok: true, ref: r.ref, supportersCount: supporters.length, supportedByMe });
});
app.get('/api/files/:name', requireAuth, async (req, res) => {
  const name = path.basename(req.params.name);
  const r = (await store.find('reports', x => x.photoPath === name))[0];
  if (!r) return res.status(404).json({ error: 'File not found.' });
  const isStaff = req.user.role && STAFF_ROLES.includes(req.user.role);
  if (r.userId !== req.user.id && !isStaff) return res.status(403).json({ error: 'Not authorised to view this file.' });
  const file = await storage.downloadPhoto(name);
  if (!file) return res.status(404).json({ error: 'File not found.' });
  res.setHeader('Content-Type', file.mime || sniffMime(file.buffer) || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(file.buffer);
});
app.post('/api/reports/:ref/info-response', requireAuth, async (req, res) => {
  const r = (await store.find('reports', x => x.ref === req.params.ref.toUpperCase()))[0];
  if (!r || r.userId !== req.user.id) return res.status(404).json({ error: 'Report not found.' });
  const note = String((req.body || {}).note || '').trim();
  if (note.length < 3) return res.status(400).json({ error: 'Enter the requested information.' });
  const now = new Date().toISOString();
  const timeline = [...(r.timeline || []), { at: now, status: r.status, note: `Reporter replied: ${note.slice(0, 500)}`, source: 'platform team' }];
  await store.update('reports', r.id, { timeline });
  await audit(req.user, 'info_response', r.id, 'Reporter replied to an information request');
  res.json({ ok: true });
});

// ---------- staff API ----------
app.get('/api/staff/reports', requireStaff(), async (req, res) => {
  const { search, category, status, sort, page: pg = 1, perPage = 20 } = req.query;
  let rows = await store.all('reports');
  if (category) rows = rows.filter(r => r.category === category);
  if (status) rows = rows.filter(r => r.status === status);
  if (search) { const q = String(search).toLowerCase(); rows = rows.filter(r => r.ref.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)); }
  rows.sort((a, b) => sort === 'oldest' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt));
  const total = rows.length, pageNum = Math.max(1, parseInt(pg, 10) || 1), per = Math.min(50, Math.max(1, parseInt(perPage, 10) || 20));
  const slice = rows.slice((pageNum - 1) * per, pageNum * per);
  const reporterNames = new Map();
  for (const r of slice) {
    if (!reporterNames.has(r.userId)) {
      const u = await store.get('users', r.userId);
      reporterNames.set(r.userId, (u || {}).name || '—');
    }
  }
  res.json({ total, page: pageNum, perPage: per, reports: slice.map(r => ({ id: r.id, ...citizenReport(r, false), reporterName: reporterNames.get(r.userId), internalNotes: r.internalNotes || [], assignedTo: r.assignedTo || null, flaggedAbuse: !!r.flaggedAbuse })) });
});
app.get('/api/staff/reports/:id', requireStaff(), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  res.json({ ...citizenReport(r, false), reporterName: (await store.get('users', r.userId) || {}).name || '—', reporterEmail: (await store.get('users', r.userId) || {}).email || '', internalNotes: r.internalNotes || [], assignedTo: r.assignedTo || null, flaggedAbuse: !!r.flaggedAbuse, infoRequests: await store.find('infoRequests', i => i.reportId === r.id) });
});
app.patch('/api/staff/reports/:id', requireStaff('super_admin', 'department_admin', 'reviewer'), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const { status, reason, note, assignedTo, publicSummary } = req.body || {};
  const patch = {};
  if (status) {
    if (!STATUSES[status]) return res.status(400).json({ error: 'Invalid status.' });
    if (['rejected', 'duplicate', 'closed', 'more_info'].includes(status) && !String(reason || '').trim()) return res.status(400).json({ error: 'A reason is required for this status.' });
    patch.status = status; patch.statusReason = String(reason || '').slice(0, 500);
    if (status === 'resolved') patch.resolvedAt = new Date().toISOString();
    patch.timeline = [...(r.timeline || []), { at: new Date().toISOString(), status, note: (note || patch.statusReason || STATUSES[status]), source: 'platform team' }];
  }
  if (assignedTo !== undefined) {
    const assignee = assignedTo ? await store.get('users', assignedTo) : null;
    if (assignedTo && (!assignee || !assignee.role)) return res.status(400).json({ error: 'Assign only to an authorised staff member.' });
    patch.assignedTo = assignedTo || null;
    if (assignedTo && r.status === 'submitted') { patch.status = 'assigned'; patch.timeline = [...(patch.timeline || r.timeline || []), { at: new Date().toISOString(), status: 'assigned', note: `Assigned to ${assignee.name}.`, source: 'platform team' }]; }
  }
  if (publicSummary !== undefined) patch.publicSummary = String(publicSummary).slice(0, 300);
  const updated = await store.update('reports', r.id, patch);
  await audit(req.user, 'report_updated', r.id, `Status=${patch.status || r.status}${patch.assignedTo ? ' assigned' : ''}`);
  res.json({ ok: true, report: updated });
});
app.post('/api/staff/reports/:id/notes', requireStaff('super_admin', 'department_admin', 'reviewer'), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const note = String((req.body || {}).note || '').trim();
  if (note.length < 2) return res.status(400).json({ error: 'Enter a note.' });
  const notes = [...(r.internalNotes || []), { at: new Date().toISOString(), authorId: req.user.id, authorName: req.user.name, note: note.slice(0, 1000) }];
  await store.update('reports', r.id, { internalNotes: notes });
  await audit(req.user, 'internal_note_added', r.id, 'Internal note added (not visible to citizens)');
  res.json({ ok: true, notes });
});
app.post('/api/staff/reports/:id/info-request', requireStaff('super_admin', 'department_admin', 'reviewer'), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const q = String((req.body || {}).question || '').trim();
  if (q.length < 3) return res.status(400).json({ error: 'Enter the question for the reporter.' });
  await store.insert('infoRequests', { id: newId('info'), reportId: r.id, question: q.slice(0, 500), at: new Date().toISOString(), by: req.user.id, status: 'open' });
  const now = new Date().toISOString();
  await store.update('reports', r.id, { status: 'more_info', statusReason: q.slice(0, 500), timeline: [...(r.timeline || []), { at: now, status: 'more_info', note: `More information requested: ${q.slice(0, 300)}`, source: 'platform team' }] });
  await audit(req.user, 'info_requested', r.id, 'Information requested from reporter');
  res.json({ ok: true });
});
app.post('/api/staff/reports/:id/duplicate', requireStaff('super_admin', 'department_admin', 'reviewer'), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const { duplicateOf, reason } = req.body || {};
  const target = (await store.find('reports', x => x.ref === String(duplicateOf || '').toUpperCase()))[0];
  if (!target || target.id === r.id) return res.status(400).json({ error: 'Enter the reference ID of the original report.' });
  await store.update('reports', r.id, { status: 'duplicate', duplicateOf: target.ref, statusReason: String(reason || `Duplicate of ${target.ref}`).slice(0, 500), timeline: [...(r.timeline || []), { at: new Date().toISOString(), status: 'duplicate', note: `Marked as duplicate of ${target.ref}.`, source: 'platform team' }] });
  await audit(req.user, 'marked_duplicate', r.id, `Duplicate of ${target.ref}`);
  res.json({ ok: true });
});
app.post('/api/staff/reports/:id/escalate', requireStaff('super_admin', 'department_admin', 'reviewer'), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const due = String((req.body || {}).dueDate || '');
  await store.update('reports', r.id, { escalated: true, escalationDue: due || null });
  await audit(req.user, 'escalated', r.id, `Escalated${due ? ' — due ' + due : ''}`);
  res.json({ ok: true });
});
app.post('/api/staff/reports/:id/map-visibility', requireStaff('super_admin', 'department_admin', 'reviewer'), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const approved = (req.body || {}).approved === true;
  if (approved && !r.consentMap) return res.status(400).json({ error: 'The reporter did not consent to the public map.' });
  await store.update('reports', r.id, { mapApproved: approved });
  await audit(req.user, approved ? 'map_approved' : 'map_rejected', r.id, approved ? 'Approved for public map' : 'Rejected for public map');
  res.json({ ok: true });
});
app.post('/api/staff/reports/:id/abuse', requireStaff('super_admin', 'department_admin', 'reviewer'), async (req, res) => {
  const r = await store.get('reports', req.params.id);
  if (!r) return res.status(404).json({ error: 'Report not found.' });
  const flagged = (req.body || {}).flagged !== false;
  await store.update('reports', r.id, { flaggedAbuse: flagged });
  await audit(req.user, flagged ? 'abuse_flagged' : 'abuse_cleared', r.id, flagged ? 'Flagged as abusive/inappropriate' : 'Abuse flag cleared');
  res.json({ ok: true });
});
app.get('/api/staff/audit', requireStaff(), async (req, res) => {
  const rows = (await store.all('auditLog')).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200);
  res.json(rows);
});
app.get('/api/staff/export.csv', requireStaff('super_admin', 'department_admin'), async (req, res) => {
  const rows = await store.all('reports');
  await audit(req.user, 'export_csv', null, `Exported ${rows.length} reports (CSV)`);
  const head = 'ref,category,status,created_at,resolved_at,address\n';
  const body = rows.map(r => [r.ref, r.category, r.status, r.createdAt, r.resolvedAt || '', `"${String(r.address || '').replace(/"/g, '""')}"`].join(',')).join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="namma-civic-reports.csv"');
  res.send(head + body);
});
app.post('/api/staff/invite', requireStaff('super_admin', 'department_admin'), async (req, res) => {
  const { email, role } = req.body || {};
  if (!EMAIL_RE.test(String(email || ''))) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!STAFF_ROLES.includes(role)) return res.status(400).json({ error: 'Choose a valid role.' });
  if (role === 'super_admin' && req.user.role !== 'super_admin') return res.status(403).json({ error: 'Only a super admin can invite another super admin.' });
  const code = crypto.randomBytes(6).toString('hex').toUpperCase();
  const inv = await store.insert('invites', { id: newId('inv'), email: String(email).toLowerCase(), role, code, used: false, createdBy: req.user.id, createdAt: new Date().toISOString() });
  await audit(req.user, 'staff_invited', null, `Invited ${email} as ${role}`);
  res.status(201).json({ ok: true, invite: { email: inv.email, role: inv.role, code: inv.code, note: 'Share this code with the invitee. They register with this email; the role is applied server-side on registration.' } });
});
app.get('/api/staff/users', requireStaff('super_admin', 'department_admin'), async (req, res) => {
  res.json((await store.all('users')).map(u => publicUser(u)));
});
app.patch('/api/staff/users/:id/role', requireStaff('super_admin'), async (req, res) => {
  const { role } = req.body || {};
  if (role !== null && !STAFF_ROLES.includes(role)) return res.status(400).json({ error: 'Choose a valid role or null to remove staff access.' });
  const u = await store.get('users', req.params.id);
  if (!u) return res.status(404).json({ error: 'User not found.' });
  await store.update('users', u.id, { role: role || null });
  await audit(req.user, 'role_changed', null, `Role of ${u.email} set to ${role || 'none'}`);
  res.json({ ok: true });
});
app.get('/api/staff/deletion-requests', requireStaff('super_admin'), async (req, res) => res.json(await store.all('deletionRequests')));
app.get('/api/staff/backend', requireStaff(), async (req, res) => res.json({ backend: store.mode(), firebaseConfigured: store.firebaseConfigured() }));

// ---------- fallback / 404 ----------
app.use(async (req, res) => res.status(404).send(layout('Not found', '<section class="section"><div class="container narrow"><h1>Page not found</h1><p>The page you asked for does not exist.</p><p><a class="btn btn-primary" href="/">Go home</a></p></div></section>')));
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'Photo must be 5 MB or smaller.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Namma Civic running on http://localhost:${PORT} — backend: ${store.mode()}`));
  // Non-blocking: warns at startup if the OTP table has not been created yet
  // (supabase/migrations/001_otp_challenges.sql). The app keeps running; OTP
  // endpoints return 503 until the table exists.
  otp.checkOtpStore().catch(() => {});
}
module.exports = app;
