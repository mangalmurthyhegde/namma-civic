// Namma Civic — automated tests (Node test runner, no extra framework).
// Test fixtures live ONLY in these tests and are deleted in teardown; they never
// reach a deployed environment and the dev store starts empty.
//
// Two-step auth: this suite runs against the TEST DOUBLES in test-doubles.js
// (fake Supabase Auth with real scrypt checks, in-memory OTP store, capturing
// mailer) so `npm test` stays offline and deterministic. The real Supabase +
// Gmail paths are verified separately in the Phase 6 end-to-end check.
'use strict';
// Raise the rate limits for the test run (the OTP flow makes many calls
// from one IP). Production defaults (20 / 10) are unchanged.
process.env.AUTH_RATE_LIMIT_MAX = '1000';
process.env.OTP_RATE_LIMIT_MAX = '1000';
const { installTestDoubles, lastOtpFor, getCookie } = require('./test-doubles');
const { outbox } = installTestDoubles();
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const app = require('../server/app');
const store = require('../server/store');
const { stripJpeg } = require('../server/exif');

let server, base;
const created = { users: [], reports: [], audits: [] };

before(async () => {
  await new Promise(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; res(); }); });
});
after(async () => {
  // delete every fixture created by these tests
  for (const id of created.reports) await store.remove('reports', id);
  for (const id of created.users) await store.remove('users', id);
  // remove audit entries tied to created reports/users, plus any TESTFIX-labelled entries
  for (const a of await store.all('auditLog')) {
    if (created.reports.includes(a.reportId) || created.users.includes(a.actorId) || String(a.detail || '').includes('TESTFIX')) await store.remove('auditLog', a.id);
  }
  await new Promise(res => server.close(res));
});
async function req(path, opts = {}) { const r = await fetch(base + path, opts); const body = await r.json().catch(() => ({})); return { r, body }; }
// Register + complete the Gmail OTP step, returning a usable session cookie.
async function register(email, password = 'TestPass123') {
  const { r, body } = await req('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Test User', email, password, consent: true }) });
  assert.equal(r.status, 201, JSON.stringify(body));
  assert.equal(body.step, 'otp_required', 'registration must require the OTP step, not issue a session');
  assert.equal(getCookie(r, 'nc_session'), null, 'no session cookie may be issued before OTP verification');
  created.users.push(body.user.id); // push early: a later assertion failure must not leak the fixture
  const pending = getCookie(r, 'nc_pending');
  assert.ok(pending, 'pending-2FA cookie must be set after registration');
  const code = lastOtpFor(email, 'register');
  assert.ok(code, 'an OTP email must have been sent');
  const v = await req('/api/auth/otp/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: pending }, body: JSON.stringify({ challengeId: body.challengeId, code }) });
  assert.equal(v.r.status, 200, JSON.stringify(v.body));
  const cookie = getCookie(v.r, 'nc_session');
  assert.ok(cookie, 'a session cookie must be issued after OTP verification');
  return { user: v.body.user, cookie };
}
function auth(cookie) { return { 'Content-Type': 'application/json', Cookie: cookie }; }

test('health + empty public stats', async () => {
  const { r, body } = await req('/api/health');
  assert.equal(r.status, 200); assert.equal(body.ok, true);
  const s = await req('/api/public/stats');
  assert.equal(typeof s.body.total, 'number');
});

test('public config omits the CARTO key when unset', async () => {
  delete process.env.CARTO_API_KEY;
  const { body } = await req('/api/public/config');
  assert.equal(body.cartoApiKey, null);
});

test('public config returns the CARTO key when set', async () => {
  process.env.CARTO_API_KEY = 'test-key-123';
  try {
    const { body } = await req('/api/public/config');
    assert.equal(body.cartoApiKey, 'test-key-123');
  } finally { delete process.env.CARTO_API_KEY; }
});

test('auth: register, login, wrong password rejected (two-step)', async () => {
  const { user } = await register('citizen-test@example.com');
  assert.equal(user.email, 'citizen-test@example.com');
  assert.equal(user.passwordHash, undefined);
  // Wrong password -> 401, no OTP step.
  const bad = await req('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'citizen-test@example.com', password: 'wrongpass' }) });
  assert.equal(bad.r.status, 401);
  assert.equal(bad.body.step, undefined);
  // Right password -> OTP step only, no session cookie yet.
  const ok = await req('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'citizen-test@example.com', password: 'TestPass123' }) });
  assert.equal(ok.r.status, 200);
  assert.equal(ok.body.step, 'otp_required');
  assert.equal(getCookie(ok.r, 'nc_session'), null);
  const pending = getCookie(ok.r, 'nc_pending');
  assert.ok(pending);
  const code = lastOtpFor('citizen-test@example.com', 'login');
  assert.ok(code);
  const v = await req('/api/auth/otp/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: pending }, body: JSON.stringify({ challengeId: ok.body.challengeId, code }) });
  assert.equal(v.r.status, 200);
  assert.ok(getCookie(v.r, 'nc_session'));
  // The verified session works.
  const me = await req('/api/auth/me', { headers: { Cookie: getCookie(v.r, 'nc_session') } });
  assert.equal(me.r.status, 200);
  assert.equal(me.body.user.email, 'citizen-test@example.com');
});

test('report submission issues a reference ID only after write; ownership enforced', async () => {
  const a = await register('owner-test@example.com');
  const b = await register('other-test@example.com');
  const fd = new FormData();
  fd.set('category', 'roads-potholes'); fd.set('title', 'TESTFIX pothole on test street');
  fd.set('description', 'TESTFIX large pothole near the junction, noticed yesterday.');
  fd.set('address', 'Test Street, Bengaluru'); fd.set('lat', '12.9716'); fd.set('lng', '77.5946');
  fd.set('contactPreference', 'email'); fd.set('consentContact', 'true'); fd.set('consentMap', 'true');
  const res = await fetch(base + '/api/reports', { method: 'POST', headers: { Cookie: a.cookie }, body: fd });
  const resText = await res.text();
  assert.equal(res.status, 201, resText);
  const d = JSON.parse(resText);
  assert.match(d.ref, /^NC-\d{4}-[A-Z0-9]{6}$/);
  const rep = (await store.find('reports', x => x.ref === d.ref))[0];
  created.reports.push(rep.id);
  // owner can view
  const own = await req('/api/reports/' + d.ref, { headers: auth(a.cookie) });
  assert.equal(own.r.status, 200);
  // another citizen cannot
  const other = await req('/api/reports/' + d.ref, { headers: auth(b.cookie) });
  assert.equal(other.r.status, 403);
  // anonymous cannot
  const anon = await req('/api/reports/' + d.ref);
  assert.equal(anon.r.status, 401);
});

test('photo upload stores the EXIF-stripped image and serves it to the owner only', async () => {
  const a = await register('photo-test@example.com');
  // minimal JPEG with a fake GPS EXIF segment (same shape as the strip test)
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, 10]), Buffer.from('ExifGPS-TESTFIX')]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda, 0, 8, 1, 2, 3, 4, 5, 6]), Buffer.from([0xff, 0xd9])]);
  const fd = new FormData();
  fd.set('category', 'roads-potholes'); fd.set('title', 'TESTFIX pothole with photo');
  fd.set('description', 'TESTFIX pothole with a photo attached.');
  fd.set('address', 'Test Street, Bengaluru'); fd.set('lat', '12.9716'); fd.set('lng', '77.5946');
  fd.set('contactPreference', 'email'); fd.set('consentContact', 'true'); fd.set('consentMap', 'false');
  fd.set('photo', new Blob([jpeg], { type: 'image/jpeg' }), 'photo.jpg');
  const res = await fetch(base + '/api/reports', { method: 'POST', headers: { Cookie: a.cookie }, body: fd });
  const resText = await res.text();
  assert.equal(res.status, 201, resText);
  const d = JSON.parse(resText);
  assert.equal(d.report.hasPhoto, true);
  const rep = (await store.find('reports', x => x.ref === d.ref))[0];
  created.reports.push(rep.id);
  assert.ok(rep.photoPath, 'stored report must record the photo path');
  const file = await fetch(base + '/api/files/' + rep.photoPath, { headers: { Cookie: a.cookie } });
  assert.equal(file.status, 200);
  const buf = Buffer.from(await file.arrayBuffer());
  assert.equal(buf.includes(Buffer.from('ExifGPS-TESTFIX')), false, 'stored photo must not contain EXIF GPS bytes');
  assert.equal(buf[0], 0xff); assert.equal(buf[1], 0xd8);
  // another citizen cannot fetch it
  const b = await register('photo-other@example.com');
  const denied = await fetch(base + '/api/files/' + rep.photoPath, { headers: { Cookie: b.cookie } });
  assert.equal(denied.status, 403);
});

test('citizen cannot reach staff APIs without a server-verified role', async () => {
  const a = await register('norole-test@example.com');
  const q = await req('/api/staff/reports', { headers: auth(a.cookie) });
  assert.equal(q.r.status, 403);
  const ex = await req('/api/staff/export.csv', { headers: auth(a.cookie) });
  assert.equal(ex.r.status, 403);
});

test('internal notes never reach citizen APIs', async () => {
  const a = await register('noteowner-test@example.com');
  const fd = new FormData();
  fd.set('category', 'garbage-waste'); fd.set('title', 'TESTFIX waste pile');
  fd.set('description', 'TESTFIX uncollected waste for a week.');
  fd.set('address', 'Test Lane, Bengaluru'); fd.set('lat', '12.98'); fd.set('lng', '77.60');
  fd.set('contactPreference', 'email'); fd.set('consentContact', 'true'); fd.set('consentMap', 'false');
  const res = await fetch(base + '/api/reports', { method: 'POST', headers: { Cookie: a.cookie }, body: fd });
  const resText = await res.text();
  assert.equal(res.status, 201, resText);
  const d = JSON.parse(resText);
  const rep = (await store.find('reports', x => x.ref === d.ref))[0];
  created.reports.push(rep.id);
  await store.update('reports', rep.id, { internalNotes: [{ at: new Date().toISOString(), authorName: 'Staff', note: 'TESTFIX secret internal note' }] });
  const own = await req('/api/reports/' + d.ref, { headers: auth(a.cookie) });
  assert.equal(JSON.stringify(own.body).includes('secret internal note'), false);
  assert.equal(own.body.internalNotes, undefined);
});

test('EXIF strip removes APP1 GPS segment from a crafted JPEG', () => {
  // minimal JPEG: SOI, APP1 with fake GPS bytes, SOS + scan, EOI
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, 10]), Buffer.from('ExifGPS-TESTFIX')]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda, 0, 8, 1, 2, 3, 4, 5, 6]), Buffer.from([0xff, 0xd9])]);
  const out = stripJpeg(jpeg);
  assert.equal(out.includes(Buffer.from('ExifGPS-TESTFIX')), false);
  assert.equal(out[0], 0xff); assert.equal(out[1], 0xd8);
});

test('public map is empty until consented + staff-approved', async () => {
  const m = await req('/api/public/map');
  assert.equal(m.r.status, 200);
  assert.ok(Array.isArray(m.body));
  // any fixture reports above were consentMap=true but NOT staff-approved, so none may appear
  assert.equal(m.body.length, 0);
});

test('analytics handles zero/low records honestly', async () => {
  const a = await req('/api/analytics');
  assert.equal(a.r.status, 200);
  assert.equal(typeof a.body.recordCount, 'number');
  assert.ok('limitations' in a.body);
});

test('community support, nearby check, and public report privacy enforced', async () => {
  const a = await register('sup-owner@example.com');
  const b = await register('sup-citizen@example.com');
  const fd = new FormData();
  fd.set('category', 'traffic-signals');
  fd.set('title', 'TESTFIX broken signal at Silk Board');
  fd.set('description', 'TESTFIX traffic signal is completely dark during peak hours.');
  fd.set('address', 'Silk Board, Bengaluru');
  fd.set('lat', '12.9177');
  fd.set('lng', '77.6238');
  fd.set('contactPreference', 'email');
  fd.set('consentContact', 'true');
  fd.set('consentMap', 'true');
  const res = await fetch(base + '/api/reports', { method: 'POST', headers: { Cookie: a.cookie }, body: fd });
  assert.equal(res.status, 201);
  const d = await res.json();
  const rep = (await store.find('reports', x => x.ref === d.ref))[0];
  created.reports.push(rep.id);

  // Before staff map approval, public endpoint returns 404 and another citizen cannot support it
  const pubBefore = await req('/api/public/reports/' + d.ref);
  assert.equal(pubBefore.r.status, 404);
  const supDenied = await req('/api/reports/' + d.ref + '/support', { method: 'POST', headers: auth(b.cookie) });
  assert.equal(supDenied.r.status, 403);

  // Nearby check for owner shows own report, for another user shows nothing until approved
  const nearbyOtherBefore = await req('/api/reports/nearby?lat=12.9178&lng=77.6239', { headers: auth(b.cookie) });
  assert.equal(nearbyOtherBefore.body.length, 0);
  const nearbyOwner = await req('/api/reports/nearby?lat=12.9178&lng=77.6239', { headers: auth(a.cookie) });
  assert.equal(nearbyOwner.body.length, 1);
  assert.equal(nearbyOwner.body[0].ref, d.ref);

  // Approve for public map -> public report accessible (generalised, no PII), support toggles once per user
  await store.update('reports', rep.id, { mapApproved: true, publicSummary: 'Signal dark near junction' });
  const pubAfter = await req('/api/public/reports/' + d.ref);
  assert.equal(pubAfter.r.status, 200);
  assert.equal(pubAfter.body.summary, 'Signal dark near junction');
  assert.equal(pubAfter.body.userId, undefined);

  const supAdd = await req('/api/reports/' + d.ref + '/support', { method: 'POST', headers: auth(b.cookie) });
  assert.equal(supAdd.r.status, 200);
  assert.equal(supAdd.body.supportersCount, 1);
  assert.equal(supAdd.body.supportedByMe, true);

  // Second click toggles off instead of inflating count
  const supRemove = await req('/api/reports/' + d.ref + '/support', { method: 'POST', headers: auth(b.cookie) });
  assert.equal(supRemove.r.status, 200);
  assert.equal(supRemove.body.supportersCount, 0);
  assert.equal(supRemove.body.supportedByMe, false);
});

test('reverse-geocode rejects coordinates outside Bengaluru', async () => {
  const r = await req('/api/reverse-geocode?lat=28.6139&lng=77.2090');
  assert.equal(r.r.status, 400);
});
