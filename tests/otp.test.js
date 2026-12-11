// Namma Civic — two-step email authentication tests (Node test runner).
// Covers the spec's test list: registration + OTP, password validation, OTP
// verification, wrong/expired codes, 5-attempt lockout, resend cooldown,
// hourly send cap, previous-OTP invalidation, replay prevention, no session
// before OTP, no session after failed OTP, enumeration protection, Gmail
// delivery failure, Supabase failure, staff roles, reporting with a verified
// session, EN + KN messages, password reset, and legacy-account migration.
//
// Runs against the TEST DOUBLES in test-doubles.js (fake Supabase Auth with
// real scrypt checks, in-memory OTP store, capturing mailer). The real
// Supabase + Gmail paths are verified separately in the Phase 6 end-to-end
// check.
'use strict';
process.env.AUTH_RATE_LIMIT_MAX = '1000';
process.env.OTP_RATE_LIMIT_MAX = '1000';
const { installTestDoubles, lastOtpFor, getCookie, getOtpStore, setFailMailer, supabase } = require('./test-doubles');
const { fake, otpStore } = installTestDoubles();
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const app = require('../server/app');
const store = require('../server/store');
const { hashPassword, newId } = require('../server/auth');

let server, base;
const created = { users: [], reports: [], invites: [] };

before(async () => {
  await new Promise(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; res(); }); });
});
after(async () => {
  for (const id of created.reports) await store.remove('reports', id);
  for (const id of created.users) await store.remove('users', id);
  for (const id of created.invites) await store.remove('invites', id);
  for (const a of await store.all('auditLog')) {
    if (created.users.includes(a.actorId) || String(a.detail || '').includes('TESTFIX')) await store.remove('auditLog', a.id);
  }
  await new Promise(res => server.close(res));
});
async function req(p, opts = {}) { const r = await fetch(base + p, opts); const body = await r.json().catch(() => ({})); return { r, body }; }
const json = o => ({ 'Content-Type': 'application/json', ...o });

// Register (step 1 only): returns { r, body, pending } — no session is issued.
// Pushes the new user id to the teardown list immediately, so a later
// assertion failure cannot leak the fixture into the next run.
async function registerRaw(email, password = 'TestPass123') {
  const { r, body } = await req('/api/auth/register', { method: 'POST', headers: json(), body: JSON.stringify({ name: 'Test User', email, password, consent: true }) });
  if (r.status === 201 && body.user) created.users.push(body.user.id);
  return { r, body, pending: getCookie(r, 'nc_pending') };
}
async function loginRaw(email, password = 'TestPass123') {
  const { r, body } = await req('/api/auth/login', { method: 'POST', headers: json(), body: JSON.stringify({ email, password }) });
  return { r, body, pending: getCookie(r, 'nc_pending') };
}
async function verifyOtp(pending, challengeId, code) {
  return req('/api/auth/otp/verify', { method: 'POST', headers: json({ Cookie: pending }), body: JSON.stringify({ challengeId, code }) });
}
// Full flow: register + verify, returning a usable session cookie.
async function registerVerified(email, password = 'TestPass123') {
  const { r, body, pending } = await registerRaw(email, password);
  assert.equal(r.status, 201, JSON.stringify(body));
  const code = lastOtpFor(email, 'register');
  assert.ok(code, 'OTP email must have been sent');
  const v = await verifyOtp(pending, body.challengeId, code);
  assert.equal(v.r.status, 200, JSON.stringify(v.body));
  created.users.push(body.user.id);
  return { user: v.body.user, cookie: getCookie(v.r, 'nc_session') };
}
function rowsFor(email, purpose) {
  return [...otpStore.__rows.values()].filter(x => x.email === email && (!purpose || x.purpose === purpose));
}
function backdateRows(email, purpose, msAgo) {
  for (const row of rowsFor(email, purpose)) row.created_at = new Date(Date.now() - msAgo).toISOString();
}

test('1. successful registration + OTP request (no session before OTP)', async () => {
  const { r, body, pending } = await registerRaw('otp-reg@example.com');
  assert.equal(r.status, 201);
  assert.equal(body.step, 'otp_required');
  assert.ok(body.challengeId);
  assert.ok(pending, 'pending-2FA cookie must be set');
  assert.equal(getCookie(r, 'nc_session'), null, 'no session cookie before OTP');
  const code = lastOtpFor('otp-reg@example.com', 'register');
  assert.ok(code, 'OTP email must be sent');
  assert.match(code, /^\d{6}$/, 'OTP must be six digits');
  const me = await req('/api/auth/me');
  assert.equal(me.r.status, 401, 'no session exists before OTP verification');
  // Clean up the unverified account for teardown.
  created.users.push(body.user.id);
});

test('2. successful password validation (login reaches OTP step)', async () => {
  await registerVerified('otp-login@example.com');
  const { r, body, pending } = await loginRaw('otp-login@example.com');
  assert.equal(r.status, 200);
  assert.equal(body.step, 'otp_required');
  assert.ok(body.challengeId);
  assert.ok(pending);
  assert.equal(getCookie(r, 'nc_session'), null);
  assert.ok(lastOtpFor('otp-login@example.com', 'login'));
});

test('3. successful OTP verification issues a session', async () => {
  const { r, body, pending } = await registerRaw('otp-ok@example.com');
  const code = lastOtpFor('otp-ok@example.com', 'register');
  const v = await verifyOtp(pending, body.challengeId, code);
  assert.equal(v.r.status, 200);
  assert.equal(v.body.user.email, 'otp-ok@example.com');
  const cookie = getCookie(v.r, 'nc_session');
  assert.ok(cookie, 'session cookie must be issued after OTP verification');
  const clearedPending = getCookie(v.r, 'nc_pending');
  assert.ok(clearedPending === null || clearedPending === 'nc_pending=', 'pending cookie must be cleared after success');
  const me = await req('/api/auth/me', { headers: { Cookie: cookie } });
  assert.equal(me.r.status, 200);
  assert.equal(me.body.user.emailVerified, true, 'email must be marked verified after OTP success');
  created.users.push(body.user.id);
});

test('4. incorrect OTP is rejected with attempts left', async () => {
  const { r, body, pending } = await registerRaw('otp-wrong@example.com');
  const v = await verifyOtp(pending, body.challengeId, '000000');
  assert.equal(v.r.status, 400);
  assert.equal(v.body.attemptsLeft, 4);
  assert.equal(getCookie(v.r, 'nc_session'), null);
  created.users.push(body.user.id);
});

test('5. expired OTP is rejected', async () => {
  const { r, body, pending } = await registerRaw('otp-exp@example.com');
  const code = lastOtpFor('otp-exp@example.com', 'register');
  // Age the challenge past its 10-minute expiry (white-box time control).
  for (const row of rowsFor('otp-exp@example.com', 'register')) row.expires_at = new Date(Date.now() - 1000).toISOString();
  const v = await verifyOtp(pending, body.challengeId, code);
  assert.equal(v.r.status, 410);
  assert.match(v.body.error, /expired/i);
  created.users.push(body.user.id);
});

test('6. five failed attempts lock the challenge out', async () => {
  const { r, body, pending } = await registerRaw('otp-lock@example.com');
  const code = lastOtpFor('otp-lock@example.com', 'register');
  let last;
  for (let i = 0; i < 5; i++) last = await verifyOtp(pending, body.challengeId, '111111');
  assert.equal(last.r.status, 429);
  assert.match(last.body.error, /too many/i);
  // Even the correct code no longer works after exhaustion.
  const after = await verifyOtp(pending, body.challengeId, code);
  assert.equal(after.r.status, 400);
  assert.match(after.body.error, /no longer valid/i);
  created.users.push(body.user.id);
});

test('7. resend cooldown (60s) is enforced', async () => {
  const { r, body, pending } = await registerRaw('otp-cool@example.com');
  assert.equal(r.status, 201);
  const again = await req('/api/auth/otp/request', { method: 'POST', headers: json({ Cookie: pending }), body: JSON.stringify({}) });
  assert.equal(again.r.status, 429);
  assert.ok(again.body.retryAfterMs > 0);
  created.users.push(body.user.id);
});

test('8. hourly email send limit (3 per email) is enforced', async () => {
  const { r, body, pending } = await registerRaw('otp-cap@example.com');
  assert.equal(r.status, 201);
  // Two more sends inside the last hour (backdated past the 60s cooldown),
  // so this email already used all 3 hourly sends.
  backdateRows('otp-cap@example.com', 'register', 5 * 60 * 1000);
  const storeRows = rowsFor('otp-cap@example.com', 'register');
  for (let i = 0; i < 2; i++) {
    otpStore.__rows.set(`seed-${i}`, { id: `seed-${i}`, email: 'otp-cap@example.com', purpose: 'register', code_hash: 'seed', attempts: 0, expires_at: new Date(Date.now() + 600000).toISOString(), consumed_at: null, created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString() });
  }
  assert.equal(rowsFor('otp-cap@example.com', 'register').length, 3);
  const again = await req('/api/auth/otp/request', { method: 'POST', headers: json({ Cookie: pending }), body: JSON.stringify({}) });
  assert.equal(again.r.status, 429);
  assert.match(again.body.error, /too many codes/i);
  created.users.push(body.user.id);
});

test('9. previous OTP is invalidated when a new one is issued', async () => {
  const { r, body, pending } = await registerRaw('otp-inv@example.com');
  const code1 = lastOtpFor('otp-inv@example.com', 'register');
  // Age the first challenge past the 60s cooldown so a resend is allowed.
  backdateRows('otp-inv@example.com', 'register', 61 * 1000);
  const resend = await req('/api/auth/otp/request', { method: 'POST', headers: json({ Cookie: pending }), body: JSON.stringify({}) });
  assert.equal(resend.r.status, 200);
  assert.ok(resend.body.challengeId);
  assert.notEqual(resend.body.challengeId, body.challengeId);
  const code2 = lastOtpFor('otp-inv@example.com', 'register');
  assert.notEqual(code2, code1);
  // The old code is dead even with its original pending cookie.
  const old = await verifyOtp(pending, body.challengeId, code1);
  assert.equal(old.r.status, 400);
  assert.match(old.body.error, /no longer valid/i);
  // The new code works with the new pending cookie.
  const fresh = await verifyOtp(getCookie(resend.r, 'nc_pending'), resend.body.challengeId, code2);
  assert.equal(fresh.r.status, 200);
  created.users.push(body.user.id);
});

test('10. OTP replay is prevented', async () => {
  const { r, body, pending } = await registerRaw('otp-replay@example.com');
  const code = lastOtpFor('otp-replay@example.com', 'register');
  const first = await verifyOtp(pending, body.challengeId, code);
  assert.equal(first.r.status, 200);
  const second = await verifyOtp(pending, body.challengeId, code);
  assert.equal(second.r.status, 400);
  assert.match(second.body.error, /no longer valid/i);
  assert.equal(getCookie(second.r, 'nc_session'), null, 'replay must not issue a second session');
  created.users.push(body.user.id);
});

test('11. no authenticated cookie before OTP verification', async () => {
  const { r, body } = await registerRaw('otp-nosess@example.com');
  assert.equal(getCookie(r, 'nc_session'), null);
  const me = await req('/api/auth/me');
  assert.equal(me.r.status, 401);
  const staff = await req('/api/staff/reports');
  assert.equal(staff.r.status, 403);
  created.users.push(body.user.id);
});

test('12. no session after failed OTP verification', async () => {
  const { r, body, pending } = await registerRaw('otp-fail@example.com');
  const v = await verifyOtp(pending, body.challengeId, '999999');
  assert.equal(v.r.status, 400);
  assert.equal(getCookie(v.r, 'nc_session'), null);
  const me = await req('/api/auth/me');
  assert.equal(me.r.status, 401);
  created.users.push(body.user.id);
});

test('13. email enumeration protection', async () => {
  // Login: nonexistent email vs wrong password for a real account — identical.
  await registerVerified('otp-enum@example.com');
  const noUser = await loginRaw('nobody-here-xyz@example.com', 'Whatever123');
  const wrongPass = await loginRaw('otp-enum@example.com', 'WrongPass999');
  assert.equal(noUser.r.status, 401);
  assert.equal(wrongPass.r.status, 401);
  assert.deepEqual(noUser.body, wrongPass.body);
  // Forgot: nonexistent vs existing — identical response shape and message.
  const forgotMissing = await req('/api/auth/forgot', { method: 'POST', headers: json(), body: JSON.stringify({ email: 'nobody-here-xyz@example.com' }) });
  const before = (await req('/api/auth/forgot', { method: 'POST', headers: json(), body: JSON.stringify({ email: 'otp-enum@example.com' }) }));
  assert.equal(forgotMissing.r.status, 200);
  assert.equal(before.r.status, 200);
  assert.equal(forgotMissing.body.message, before.body.message);
  assert.ok(typeof forgotMissing.body.challengeId === 'string' && forgotMissing.body.challengeId.length > 0);
  assert.ok(typeof before.body.challengeId === 'string' && before.body.challengeId.length > 0);
  assert.equal(lastOtpFor('nobody-here-xyz@example.com', 'reset'), null, 'no email may be sent for a nonexistent account');
  assert.ok(lastOtpFor('otp-enum@example.com', 'reset'), 'an email must be sent for a real account');
  // OTP verify with a random challenge id — generic error, no detail.
  const { pending } = await loginRaw('otp-enum@example.com');
  const random = await verifyOtp(pending, '00000000-0000-0000-0000-000000000000', '123456');
  assert.equal(random.r.status, 400);
  assert.match(random.body.error, /no longer valid/i);
});

test('14. Gmail API delivery failure is handled (and the code is invalidated)', async () => {
  setFailMailer(true);
  try {
    const { r, body, pending } = await registerRaw('otp-mailfail@example.com');
    assert.equal(r.status, 502);
    assert.equal(body.step, 'otp_required');
    assert.equal(body.otpDeliveryFailed, true);
    assert.equal(getCookie(r, 'nc_session'), null);
    assert.equal(lastOtpFor('otp-mailfail@example.com', 'register'), null, 'no email was delivered');
    // The undelivered challenge must be consumed, not left brute-forceable.
    const rows = rowsFor('otp-mailfail@example.com', 'register');
    assert.equal(rows.length, 1);
    assert.ok(rows[0].consumed_at, 'failed-delivery challenge must be invalidated');
    // Recovery: resend works once Gmail is back (the 60s cooldown still
    // applies to the failed attempt, so age the row past it first).
    setFailMailer(false);
    backdateRows('otp-mailfail@example.com', 'register', 61 * 1000);
    const resend = await req('/api/auth/otp/request', { method: 'POST', headers: json({ Cookie: pending }), body: JSON.stringify({}) });
    assert.equal(resend.r.status, 200, JSON.stringify(resend.body));
    const code = lastOtpFor('otp-mailfail@example.com', 'register');
    assert.ok(code);
    const v = await verifyOtp(getCookie(resend.r, 'nc_pending'), resend.body.challengeId, code);
    assert.equal(v.r.status, 200);
    created.users.push(body.user.id);
  } finally {
    setFailMailer(false);
  }
});

test('15. Supabase connection failure returns 503, not a crash', async () => {
  await registerVerified('otp-sbdown@example.com');
  const failingAuth = { signInWithPassword: async () => { throw new Error('network down'); } };
  supabase.__setTestClients({ auth: failingAuth, admin: fake.admin });
  try {
    const { r, body } = await loginRaw('otp-sbdown@example.com');
    assert.equal(r.status, 503);
    assert.match(body.error, /unavailable/i);
  } finally {
    supabase.__setTestClients({ auth: fake.auth, admin: fake.admin });
  }
  // And the app still works after the outage.
  const { r } = await loginRaw('otp-sbdown@example.com');
  assert.equal(r.status, 200);
  assert.equal((await req('/api/health')).r.status, 200);
});

test('16. staff role from an invite survives the OTP flow; citizens stay blocked', async () => {
  const invite = { id: newId('inv'), email: 'otp-staff@example.com', role: 'reviewer', used: false, createdAt: new Date().toISOString() };
  await store.insert('invites', invite);
  created.invites.push(invite.id);
  const { user, cookie } = await registerVerified('otp-staff@example.com');
  assert.equal(user.role, 'reviewer', 'invite role must be applied at registration');
  const staff = await req('/api/staff/reports', { headers: { Cookie: cookie } });
  assert.equal(staff.r.status, 200);
  const citizen = await registerVerified('otp-citizen@example.com');
  const denied = await req('/api/staff/reports', { headers: { Cookie: citizen.cookie } });
  assert.equal(denied.r.status, 403);
});

test('17. civic reporting works with an OTP-verified session', async () => {
  const { cookie } = await registerVerified('otp-report@example.com');
  const fd = new FormData();
  fd.set('category', 'roads-potholes'); fd.set('title', 'TESTFIX pothole for OTP test');
  fd.set('description', 'TESTFIX large pothole near the junction, noticed yesterday.');
  fd.set('address', 'Test Street, Bengaluru'); fd.set('lat', '12.9716'); fd.set('lng', '77.5946');
  fd.set('contactPreference', 'email'); fd.set('consentContact', 'true'); fd.set('consentMap', 'true');
  const res = await fetch(base + '/api/reports', { method: 'POST', headers: { Cookie: cookie }, body: fd });
  const resText = await res.text();
  assert.equal(res.status, 201, resText);
  const d = JSON.parse(resText);
  assert.match(d.ref, /^NC-\d{4}-[A-Z0-9]{6}$/);
  const rep = (await store.find('reports', x => x.ref === d.ref))[0];
  created.reports.push(rep.id);
});

test('18. English and Kannada authentication messages ship', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'i18n.js'), 'utf8');
  const enBlock = src.split('en:')[1].split('kn:')[0];
  const knBlock = src.split('kn:')[1];
  const keys = t => [...t.matchAll(/'(auth\.[a-zA-Z.]+)':\s*'([^']*)'/g)].map(m => [m[1], m[2]]);
  const enKeys = keys(enBlock), knKeys = keys(knBlock);
  assert.equal(enKeys.length, knKeys.length, 'EN and KN auth key counts must match');
  const knMap = new Map(knKeys);
  for (const [k, v] of enKeys) {
    assert.ok(knMap.has(k), `missing KN key: ${k}`);
    assert.ok(knMap.get(k).length > 0, `empty KN value: ${k}`);
  }
  for (const k of ['auth.otp.title', 'auth.otp.codeLabel', 'auth.otp.verifyBtn', 'auth.otp.resend', 'auth.otp.expired', 'auth.reset.title', 'auth.reset.setBtn']) {
    assert.ok(enKeys.some(([key]) => key === k), `missing EN key: ${k}`);
    assert.ok(knKeys.some(([key]) => key === k), `missing KN key: ${k}`);
  }
  // The Kannada values must actually be Kannada, not English copies.
  const knTitle = knMap.get('auth.otp.title');
  assert.ok(/[ಅ-ಹ]/.test(knTitle), 'KN OTP title must be Kannada script');
  // The /auth page ships the OTP panel and its labels.
  const page = await fetch(base + '/auth');
  const html = await page.text();
  assert.ok(html.includes('id="panel-otp"'), 'OTP panel must be in the /auth page');
  assert.ok(html.includes('id="panel-reset-password"'), 'reset panel must be in the /auth page');
  assert.ok(html.includes('data-i18n="auth.otp.title"'), 'OTP title label must be present');
});

test('19. OTP verify and resend require the pending cookie', async () => {
  const v = await req('/api/auth/otp/verify', { method: 'POST', headers: json(), body: JSON.stringify({ challengeId: 'x', code: '123456' }) });
  assert.equal(v.r.status, 401);
  const rq = await req('/api/auth/otp/request', { method: 'POST', headers: json(), body: JSON.stringify({}) });
  assert.equal(rq.r.status, 401);
});

test('20. password reset works end to end (OTP, new password, old password dead)', async () => {
  const { cookie } = await registerVerified('otp-reset@example.com');
  const me1 = await req('/api/auth/me', { headers: { Cookie: cookie } });
  assert.equal(me1.r.status, 200);
  const forgot = await req('/api/auth/forgot', { method: 'POST', headers: json(), body: JSON.stringify({ email: 'otp-reset@example.com' }) });
  assert.equal(forgot.r.status, 200);
  const code = lastOtpFor('otp-reset@example.com', 'reset');
  assert.ok(code, 'reset OTP email must be sent');
  const pending = getCookie(forgot.r, 'nc_pending');
  const v = await req('/api/auth/reset/verify', { method: 'POST', headers: json({ Cookie: pending }), body: JSON.stringify({ challengeId: forgot.body.challengeId, code }) });
  assert.equal(v.r.status, 200);
  assert.equal(v.body.step, 'reset_password');
  const resetCookie = getCookie(v.r, 'nc_pending');
  const set = await req('/api/auth/reset', { method: 'POST', headers: json({ Cookie: resetCookie }), body: JSON.stringify({ password: 'NewPass456' }) });
  assert.equal(set.r.status, 200, JSON.stringify(set.body));
  // Old password is dead; old session is invalidated.
  const oldLogin = await loginRaw('otp-reset@example.com', 'TestPass123');
  assert.equal(oldLogin.r.status, 401);
  const meOld = await req('/api/auth/me', { headers: { Cookie: cookie } });
  assert.equal(meOld.r.status, 401, 'reset must invalidate existing sessions');
  // New password works through the full two-step flow.
  const { r, body, pending: p2 } = await loginRaw('otp-reset@example.com', 'NewPass456');
  assert.equal(r.status, 200);
  assert.equal(body.step, 'otp_required');
  const code2 = lastOtpFor('otp-reset@example.com', 'login');
  const v2 = await verifyOtp(p2, body.challengeId, code2);
  assert.equal(v2.r.status, 200);
});

test('21. legacy local-only account migrates to Supabase Auth on first login', async () => {
  const local = { id: newId('user'), name: 'Legacy User', email: 'otp-legacy@example.com', phone: '', passwordHash: hashPassword('LegacyPass123'), supabaseId: null, emailVerified: false, emailVerifiedAt: null, role: null, consentGivenAt: new Date().toISOString(), createdAt: new Date().toISOString() };
  await store.insert('users', local);
  created.users.push(local.id);
  const { r, body, pending } = await loginRaw('otp-legacy@example.com', 'LegacyPass123');
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.step, 'otp_required');
  const code = lastOtpFor('otp-legacy@example.com', 'register');
  assert.ok(code, 'a verification OTP must be sent for the migrated account');
  const v = await verifyOtp(pending, body.challengeId, code);
  assert.equal(v.r.status, 200);
  const after = await store.get('users', local.id);
  assert.ok(after.supabaseId, 'local user must be linked to its Supabase user');
  assert.equal(after.passwordHash, null, 'local password hash must be removed after migration');
  assert.equal(after.emailVerified, true);
});

test('22. tampered session tokens are rejected', async () => {
  const { cookie } = await registerVerified('otp-jwt@example.com');
  const me = await req('/api/auth/me', { headers: { Cookie: cookie } });
  assert.equal(me.r.status, 200);
  // Flip one character in the token payload: the signature must fail.
  const token = cookie.slice('nc_session='.length);
  const parts = token.split('.');
  assert.equal(parts.length, 3, 'session cookie must be a JWT');
  const tampered = `nc_session=${parts[0]}.${parts[1].slice(0, -1)}${parts[1].endsWith('A') ? 'B' : 'A'}.${parts[2]}`;
  const bad = await req('/api/auth/me', { headers: { Cookie: tampered } });
  assert.equal(bad.r.status, 401, 'a tampered token must not authenticate');
  // A token signed with a different secret must also fail.
  const crypto = require('node:crypto');
  const otherKey = crypto.createHash('sha256').update('a-different-secret').digest();
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ sub: 'user_x', role: null, tv: 0, iat: 0, exp: 9999999999 })).toString('base64url');
  const sig = crypto.createHmac('sha256', otherKey).update(`${header}.${body}`).digest().toString('base64url');
  const forged = await req('/api/auth/me', { headers: { Cookie: `nc_session=${header}.${body}.${sig}` } });
  assert.equal(forged.r.status, 401, 'a token signed with another secret must not authenticate');
  // The genuine cookie still works.
  const again = await req('/api/auth/me', { headers: { Cookie: cookie } });
  assert.equal(again.r.status, 200);
});
