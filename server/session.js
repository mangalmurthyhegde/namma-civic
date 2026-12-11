// Namma Civic — stateless session tokens (JWT, HS256, no new dependency).
// Replaces the old in-memory session Map, which cannot work on Vercel:
// each serverless invocation may run in a fresh instance, so a session
// created by one invocation was invisible to the next.
//
// A session token is created ONLY after both auth steps succeed (password
// via Supabase Auth + Gmail OTP). It carries { sub, role, tv, iat, exp }:
//   sub  — local user id
//   role — staff role at issue time (informational; the database row is the
//          source of truth for authorization on every request)
//   tv   — tokenVersion: must match the user's current tokenVersion in the
//          store. A password reset bumps tokenVersion, which invalidates
//          every earlier token at once.
//   exp  — 7 days after issue.
// Logout is "delete the cookie": there is no server-side state to delete.
// The token is signed with SESSION_SECRET (SHA-256 derived to a 32-byte
// key, so any secret length works). Verification fails closed (null) on
// any tampering, wrong key, unknown algorithm, or expiry.
'use strict';
const crypto = require('crypto');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function getSessionSecret() {
  return (process.env.SESSION_SECRET || '').trim() || null;
}

function sessionKey() {
  const secret = getSessionSecret();
  if (!secret) return null;
  return crypto.createHash('sha256').update(secret).digest();
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

// Throws when SESSION_SECRET is not configured — callers must not issue a
// session in that case (fail closed, never issue an unsigned token).
function signSession(user) {
  const key = sessionKey();
  if (!key) throw new Error('SESSION_SECRET is not configured');
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: user.id,
    role: user.role || null,
    tv: user.tokenVersion || 0,
    iat: now,
    exp: now + Math.floor(SESSION_TTL_MS / 1000),
  };
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', key).update(`${header}.${body}`).digest();
  return `${header}.${body}.${sig.toString('base64url')}`;
}

function verifySessionToken(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, bodyB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    if (!header || header.alg !== 'HS256') return null;
    const key = sessionKey();
    if (!key) return null;
    const expected = crypto.createHmac('sha256', key).update(`${headerB64}.${bodyB64}`).digest();
    const actual = Buffer.from(sigB64, 'base64url');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
    const payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

module.exports = { SESSION_TTL_MS, signSession, verifySessionToken, getSessionSecret };
