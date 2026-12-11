// Namma Civic — auth helpers: salted password hashing (scrypt), opaque session tokens.
'use strict';
const crypto = require('crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('scrypt:')) return false;
  const [, salt, hash] = stored.split(':');
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(check, 'hex'));
}
function newToken() { return crypto.randomBytes(32).toString('hex'); }
function newId(prefix) { return `${prefix}_${crypto.randomBytes(12).toString('hex')}`; }
// Non-sequential public reference ID, issued only after a successful write.
function newReferenceId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[crypto.randomInt(chars.length)];
  return `NC-${new Date().getFullYear()}-${s}`;
}
// Deterministic ~150m generalisation offset (hash of report id -> stable direction).
function generalisedLocation(lat, lng, metres = 150) {
  const h = crypto.createHash('sha256').update(String(lat) + ',' + String(lng)).digest();
  const angle = (h[0] / 255) * Math.PI * 2;
  const dLat = (Math.cos(angle) * metres) / 111320;
  const dLng = (Math.sin(angle) * metres) / (111320 * Math.cos((lat * Math.PI) / 180));
  return { lat: +(lat + dLat).toFixed(6), lng: +(lng + dLng).toFixed(6), approxMetres: metres };
}
// Short-lived pending-2FA token (AES-256-GCM, httpOnly cookie nc_pending).
// Binds the OTP step to the browser that passed the password step: the token
// carries the email, the Supabase user id, the local user id, the purpose and
// the challenge id. It is encrypted with SESSION_ENCRYPTION_SECRET (derived
// to a 32-byte key via SHA-256, so any secret length works). Decryption fails
// closed (null) on any tampering, wrong key or expiry. The token never
// contains a password, an OTP code or a Supabase access/refresh token.
function pendingKey() {
  const secret = (process.env.SESSION_ENCRYPTION_SECRET || '').trim();
  if (!secret) return null;
  return crypto.createHash('sha256').update(secret).digest();
}
function encryptPending(payload) {
  const key = pendingKey();
  if (!key) throw new Error('SESSION_ENCRYPTION_SECRET is not configured');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const b64 = b => b.toString('base64url');
  return `v1.${b64(iv)}.${b64(tag)}.${b64(ciphertext)}`;
}
function decryptPending(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const key = pendingKey();
    if (!key) return null;
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const payload = JSON.parse(plain);
    if (!payload || typeof payload !== 'object' || payload.v !== 1) return null;
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}
module.exports = { hashPassword, verifyPassword, newToken, newId, newReferenceId, generalisedLocation, encryptPending, decryptPending };
