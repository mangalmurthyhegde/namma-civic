// Test doubles for the two-step auth integration — automated tests ONLY.
//   - Fake Supabase Auth (in-memory users; passwords checked with the REAL
//     scrypt helpers from server/auth.js, so the password semantics are real).
//   - Capturing mailer (records sent OTP emails instead of sending them).
//   - In-memory OTP store (server/otp.js createMemoryOtpStore — the same
//     rules as the Postgres RPCs, without needing the Supabase table).
// The REAL Supabase Auth + Gmail paths are verified separately in Phase 6
// (live end-to-end test); these doubles keep `npm test` deterministic and
// offline. Production code never imports this file.
'use strict';
const { hashPassword, verifyPassword } = require('../server/auth');
const supabase = require('../server/supabase');
const mailer = require('../server/mailer');
const otp = require('../server/otp');
const store = require('../server/store');
const storage = require('../server/storage');

const outbox = []; // [{ to, code, purpose }]
let failMailer = false;
let fake = null;
let otpStore = null;

function createFakeSupabase() {
  const users = new Map(); // lowercased email -> { id, email, passwordHash, emailConfirmedAt, user_metadata }
  let seq = 0;
  // Shaped like a real supabase-js client: client.auth.signInWithPassword,
  // client.auth.admin.createUser / updateUserById / deleteUser.
  const authClient = {
    auth: {
      async signInWithPassword({ email, password }) {
        const u = users.get(String(email).toLowerCase());
        if (!u || !verifyPassword(String(password), u.passwordHash)) {
          return { data: { user: null }, error: { code: 'invalid_credentials', message: 'Invalid login credentials' } };
        }
        if (!u.emailConfirmedAt) {
          return { data: { user: { id: u.id, email: u.email } }, error: { code: 'email_not_confirmed', message: 'Email not confirmed' } };
        }
        return { data: { user: { id: u.id, email: u.email, user_metadata: u.user_metadata || {} }, session: { access_token: 'fake-access-token', refresh_token: 'fake-refresh-token' } }, error: null };
      },
    },
  };
  const adminClient = {
    auth: {
      admin: {
        async createUser({ email, password, email_confirm, user_metadata }) {
          const norm = String(email).toLowerCase();
          if (users.has(norm)) return { data: { user: null }, error: { code: 'email_exists', message: 'User already registered' } };
          const id = `fake-supabase-${++seq}`;
          users.set(norm, { id, email: norm, passwordHash: hashPassword(String(password)), emailConfirmedAt: email_confirm ? new Date().toISOString() : null, user_metadata: user_metadata || {} });
          return { data: { user: { id, email: norm, user_metadata: user_metadata || {} } }, error: null };
        },
        async updateUserById(id, attrs) {
          const u = [...users.values()].find(x => x.id === id);
          if (!u) return { data: null, error: { code: 'user_not_found', message: 'User not found' } };
          if (attrs.password) u.passwordHash = hashPassword(String(attrs.password));
          if (attrs.email_confirm) u.emailConfirmedAt = new Date().toISOString();
          return { data: { user: { id: u.id, email: u.email } }, error: null };
        },
        async deleteUser(id) {
          const entry = [...users.entries()].find(([, x]) => x.id === id);
          if (entry) users.delete(entry[0]);
          return { data: {}, error: null };
        },
      },
    },
    // The Supabase OTP store is never used in tests (the memory store is),
    // so any direct table access here is a test bug — fail loudly.
    from() { throw new Error('test double: Supabase table access must not happen in tests'); },
    rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'test double has no RPCs' } }),
  };
  return { auth: authClient, admin: adminClient, users };
}

function installTestDoubles() {
  // Test-only secrets (never the real ones from .env.local).
  process.env.OTP_HASH_SECRET = 'test-otp-hash-secret-for-automated-tests-only';
  process.env.SESSION_ENCRYPTION_SECRET = 'test-session-encryption-secret-for-automated-tests-only';
  process.env.SESSION_SECRET = 'test-session-secret-for-automated-tests-only';
  // Tests run against the local JSON store, never the Supabase adapter:
  // the fake Supabase clients below have no table access by design.
  store.__setBackendOverride('json');
  const memStorage = storage.createMemoryStorage();
  storage.__setTestStorage(memStorage);
  fake = createFakeSupabase();
  otpStore = otp.createMemoryOtpStore();
  supabase.__setTestClients({ auth: fake.auth, admin: fake.admin });
  otp.__setTestStore(otpStore);
  mailer.__setTestMailer(async ({ to, code, purpose }) => {
    if (failMailer) {
      const err = new Error('Gmail send failed');
      err.code = 'GMAIL_SEND_FAILED'; err.status = 502;
      throw err;
    }
    outbox.push({ to, code, purpose });
    return { messageId: 'test-message-id' };
  });
  return { fake, outbox, otpStore, memStorage };
}

function setFailMailer(v) { failMailer = !!v; }
function lastOtpFor(email, purpose) {
  const list = outbox.filter(m => m.to === String(email).toLowerCase() && (!purpose || m.purpose === purpose));
  return list.length ? list[list.length - 1].code : null;
}
function clearOutbox() { outbox.length = 0; }
function getOtpStore() { return otpStore; }
function getFakeSupabase() { return fake; }

// Extract one named cookie ("name=value") from a fetch response's Set-Cookie headers.
function getCookie(res, name) {
  const headers = res.headers;
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie') || ''];
  for (const c of list) {
    const m = c.match(new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
    if (m) return name + '=' + m[1];
  }
  return null;
}

module.exports = { installTestDoubles, setFailMailer, lastOtpFor, clearOutbox, getOtpStore, getFakeSupabase, getCookie, outbox, supabase };
