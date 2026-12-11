// Namma Civic — one-time-passcode challenges (two-step email authentication).
// Security model:
//   - The OTP is a 6-digit code from crypto.randomInt (never Math.random).
//   - Only an HMAC-SHA256 hash (key: OTP_HASH_SECRET) is ever stored.
//   - The plaintext code exists only in the email; it is never logged.
//   - Challenges live in Supabase PostgreSQL (table otp_challenges) and are
//     created/verified through atomic Postgres RPCs (see
//     supabase/migrations/001_otp_challenges.sql), so concurrent verification
//     cannot consume the same challenge twice.
//   - Test seam: __setTestStore() swaps the Supabase store for an in-memory
//     store with identical semantics, in automated tests ONLY. Production
//     code never calls it.
'use strict';
const crypto = require('crypto');
const { getAdminClient } = require('./supabase');
const mailer = require('./mailer');

const OTP_LENGTH = 6;
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_PER_HOUR = 3;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PURPOSES = ['login', 'register', 'reset'];

class OtpError extends Error {
  constructor(code, status, message, extra) {
    super(message || code);
    this.code = code;
    this.status = status || 400;
    if (extra) Object.assign(this, extra);
  }
}

function otpError(code, status, message, extra) { return new OtpError(code, status, message, extra); }

function generateOtp() {
  // 100000..999999 — always exactly six digits, first digit never zero.
  return String(crypto.randomInt(100000, 1000000));
}

function getHashSecret() {
  const s = (process.env.OTP_HASH_SECRET || '').trim();
  if (!s) throw otpError('OTP_NOT_CONFIGURED', 503, 'OTP hashing is not configured');
  return s;
}

function hashOtp(code) {
  return crypto.createHmac('sha256', getHashSecret()).update(String(code)).digest('hex');
}

function hashesEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// ---------------------------------------------------------------------------
// Challenge stores. Both implement:
//   createChallenge({ email, purpose, codeHash, expiresAt }) -> { id, expiresAt }
//     Atomically invalidates previous active challenges for (email, purpose),
//     enforces the 60s resend cooldown (throws OTP_COOLDOWN, retryAfterMs)
//     and the 3-sends-per-hour cap (throws OTP_LIMIT).
//   verifyChallenge({ challengeId, purpose, codeHash })
//     -> { status: 'ok'|'incorrect'|'expired'|'too_many_attempts'|'not_found'|'already_consumed', attemptsLeft }
//     Atomically increments attempts and consumes on success / exhaustion.
//   invalidateChallenge(id) -> marks consumed (best effort, e.g. after a mail failure).
// ---------------------------------------------------------------------------

const SupabaseOtpStore = {
  async createChallenge({ email, purpose, codeHash, expiresAt }) {
    const admin = getAdminClient();
    if (!admin) throw otpError('OTP_NOT_CONFIGURED', 503, 'Supabase is not configured');
    const { data, error } = await admin.rpc('create_otp_challenge', {
      p_email: email, p_purpose: purpose, p_code_hash: codeHash, p_expires_at: expiresAt,
    });
    if (error) throw mapRpcError(error);
    if (!data || !data.length) throw otpError('OTP_STORE_ERROR', 503, 'OTP challenge could not be created');
    return { id: data[0].id, expiresAt: data[0].expires_at };
  },
  async verifyChallenge({ challengeId, purpose, codeHash }) {
    const admin = getAdminClient();
    if (!admin) throw otpError('OTP_NOT_CONFIGURED', 503, 'Supabase is not configured');
    const { data, error } = await admin.rpc('verify_otp_challenge', {
      p_challenge_id: challengeId, p_purpose: purpose, p_code_hash: codeHash,
    });
    if (error) throw mapRpcError(error);
    if (!data || !data.length) return { status: 'not_found', attemptsLeft: 0 };
    return { status: data[0].status, attemptsLeft: data[0].attempts_left };
  },
  async invalidateChallenge(challengeId) {
    const admin = getAdminClient();
    if (!admin) return;
    await admin.from('otp_challenges').update({ consumed_at: new Date().toISOString() }).eq('id', challengeId).is('consumed_at', null);
  },
};

function mapRpcError(error) {
  const msg = String((error && error.message) || '');
  if (msg.includes('OTP_COOLDOWN') || error.code === 'P0001') {
    return otpError('OTP_COOLDOWN', 429, 'Wait before requesting a new code', { retryAfterMs: OTP_RESEND_COOLDOWN_MS });
  }
  if (msg.includes('OTP_LIMIT') || error.code === 'P0002') {
    return otpError('OTP_LIMIT', 429, 'Too many codes sent for this email. Try again later.');
  }
  if (msg.includes('does not exist') || error.code === 'PGRST205' || error.code === '42P01') {
    return otpError('OTP_STORE_UNAVAILABLE', 503, 'OTP storage is not set up yet');
  }
  return otpError('OTP_STORE_ERROR', 503, 'OTP storage error');
}

// In-memory store with identical semantics — automated tests ONLY.
function createMemoryOtpStore() {
  const rows = new Map(); // id -> row
  function activeFor(email, purpose) {
    const now = Date.now();
    return [...rows.values()].filter(r => r.email === email && r.purpose === purpose && !r.consumed_at && new Date(r.expires_at).getTime() > now);
  }
  return {
    __rows: rows,
    async createChallenge({ email, purpose, codeHash, expiresAt }) {
      const now = Date.now();
      const all = [...rows.values()].filter(r => r.email === email && r.purpose === purpose);
      const last = all.length ? Math.max(...all.map(r => new Date(r.created_at).getTime())) : 0;
      if (last && now - last < OTP_RESEND_COOLDOWN_MS) {
        throw otpError('OTP_COOLDOWN', 429, 'Wait before requesting a new code', { retryAfterMs: OTP_RESEND_COOLDOWN_MS - (now - last) });
      }
      const recent = all.filter(r => new Date(r.created_at).getTime() > now - 60 * 60 * 1000).length;
      if (recent >= OTP_MAX_SENDS_PER_HOUR) throw otpError('OTP_LIMIT', 429, 'Too many codes sent for this email. Try again later.');
      for (const r of activeFor(email, purpose)) r.consumed_at = new Date().toISOString();
      const id = crypto.randomUUID();
      rows.set(id, { id, email, purpose, code_hash: codeHash, attempts: 0, expires_at: expiresAt, consumed_at: null, created_at: new Date().toISOString() });
      return { id, expiresAt };
    },
    async verifyChallenge({ challengeId, purpose, codeHash }) {
      const row = rows.get(challengeId);
      if (!row || row.purpose !== purpose) return { status: 'not_found', attemptsLeft: 0 };
      if (row.consumed_at) return { status: 'already_consumed', attemptsLeft: 0 };
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        row.consumed_at = new Date().toISOString();
        return { status: 'expired', attemptsLeft: 0 };
      }
      if (row.attempts >= OTP_MAX_ATTEMPTS) {
        row.consumed_at = new Date().toISOString();
        return { status: 'too_many_attempts', attemptsLeft: 0 };
      }
      if (hashesEqual(row.code_hash, codeHash)) {
        row.consumed_at = new Date().toISOString();
        return { status: 'ok', attemptsLeft: 0 };
      }
      row.attempts += 1;
      if (row.attempts >= OTP_MAX_ATTEMPTS) {
        row.consumed_at = new Date().toISOString();
        return { status: 'too_many_attempts', attemptsLeft: 0 };
      }
      return { status: 'incorrect', attemptsLeft: OTP_MAX_ATTEMPTS - row.attempts };
    },
    async invalidateChallenge(challengeId) {
      const row = rows.get(challengeId);
      if (row && !row.consumed_at) row.consumed_at = new Date().toISOString();
    },
  };
}

let testStore = null;
function getStore() { return testStore || SupabaseOtpStore; }
function __setTestStore(store) { testStore = store || null; }
function __clearTestStore() { testStore = null; }

function isOtpConfigured() {
  if (!(process.env.OTP_HASH_SECRET || '').trim()) return false;
  if (!testStore && !getAdminClient()) return false;
  if (!mailer.__hasTestMailer() && !mailer.isMailerConfigured()) return false;
  return true;
}

// ---------------------------------------------------------------------------
// High-level flows used by the routes.
// ---------------------------------------------------------------------------

async function requestOtp({ email, purpose }) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) throw otpError('OTP_INVALID_EMAIL', 400, 'Enter a valid email address.');
  if (!PURPOSES.includes(purpose)) throw otpError('OTP_INVALID_PURPOSE', 400, 'Invalid OTP purpose.');
  if (!isOtpConfigured()) throw otpError('OTP_NOT_CONFIGURED', 503, 'Email verification is not configured yet. Contact the administrator.');
  const code = generateOtp();
  const codeHash = hashOtp(code);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);
  const challenge = await getStore().createChallenge({ email: normalized, purpose, codeHash, expiresAt: expiresAt.toISOString() });
  try {
    await mailer.sendOtpEmail({ to: normalized, code, purpose });
  } catch (err) {
    // The user never received the code: invalidate it so it cannot be
    // brute-forced later, then report a delivery failure (no code is leaked).
    try { await getStore().invalidateChallenge(challenge.id); } catch { /* best effort */ }
    if (err && err.code) throw otpError(err.code === 'MAILER_NOT_CONFIGURED' ? 'OTP_NOT_CONFIGURED' : 'OTP_DELIVERY_FAILED', err.status || 502, 'The verification email could not be sent. Try again in a minute.');
    throw otpError('OTP_DELIVERY_FAILED', 502, 'The verification email could not be sent. Try again in a minute.');
  }
  return { challengeId: challenge.id, expiresAt: expiresAt.toISOString() };
}

async function verifyOtp({ challengeId, purpose, code }) {
  if (!isOtpConfigured()) throw otpError('OTP_NOT_CONFIGURED', 503, 'Email verification is not configured yet. Contact the administrator.');
  if (!/^\d{6}$/.test(String(code || ''))) return { status: 'incorrect', attemptsLeft: null };
  if (!PURPOSES.includes(purpose)) return { status: 'not_found', attemptsLeft: 0 };
  const codeHash = hashOtp(String(code));
  return getStore().verifyChallenge({ challengeId, purpose, codeHash });
}

// Boot check: warns once at startup if the otp_challenges table is missing.
// Never throws — the app must keep running; OTP endpoints return 503 instead.
async function checkOtpStore() {
  const admin = getAdminClient();
  if (!admin) return { ok: false, reason: 'supabase-not-configured' };
  // Note: a { head: true } select returns 204 with no error even when the
  // table does not exist, so this uses a normal select (one row max).
  const { error } = await admin.from('otp_challenges').select('id').limit(1);
  if (error) {
    const msg = String(error.message || '');
    if (msg.includes('does not exist') || error.code === 'PGRST205' || error.code === '42P01') {
      console.error('[otp] otp_challenges table is missing — run supabase/migrations/001_otp_challenges.sql in the Supabase SQL Editor. OTP endpoints will return 503 until then.');
      return { ok: false, reason: 'table-missing' };
    }
    console.error('[otp] OTP store check failed:', msg.slice(0, 200));
    return { ok: false, reason: 'store-error' };
  }
  return { ok: true };
}

module.exports = {
  OTP_TTL_MS, OTP_MAX_ATTEMPTS, OTP_MAX_SENDS_PER_HOUR, OTP_RESEND_COOLDOWN_MS,
  OtpError, otpError, generateOtp, hashOtp, hashesEqual,
  requestOtp, verifyOtp, isOtpConfigured, checkOtpStore,
  createMemoryOtpStore, __setTestStore, __clearTestStore,
};
