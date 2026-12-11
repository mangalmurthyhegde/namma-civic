// Namma Civic — one-time super-admin bootstrap (server-side script, never a public sign-up).
// Usage: BOOTSTRAP_ADMIN_EMAIL=admin@example.com BOOTSTRAP_ADMIN_PASSWORD='...' BOOTSTRAP_ADMIN_NAME='Admin' npm run bootstrap-admin
// Refuses to run if a super admin already exists.
'use strict';
require('dotenv').config();
require('dotenv').config({ path: '.env.local' });
const store = require('../server/store');
const { hashPassword, newId } = require('../server/auth');
const { getAuthClient, getAdminClient, isSupabaseConfigured } = require('../server/supabase');

async function main() {
  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').toLowerCase().trim();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
  const name = process.env.BOOTSTRAP_ADMIN_NAME || 'Super Admin';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('Set BOOTSTRAP_ADMIN_EMAIL to a valid email.'); process.exit(1); }
  if (!password || password.length < 8) { console.error('Set BOOTSTRAP_ADMIN_PASSWORD (at least 8 characters).'); process.exit(1); }
  const existingSuper = (await store.find('users', u => u.role === 'super_admin'))[0];
  if (existingSuper) { console.error(`A super admin already exists (${existingSuper.email}). Bootstrap refused.`); process.exit(1); }
  const existing = (await store.find('users', u => u.email === email))[0];
  if (existing) {
    await store.update('users', existing.id, { role: 'super_admin' });
    console.log(`Existing account ${email} promoted to super_admin.`);
  } else {
    await store.insert('users', { id: newId('user'), name, email, phone: '', passwordHash: hashPassword(password), role: 'super_admin', consentGivenAt: new Date().toISOString(), createdAt: new Date().toISOString() });
    console.log(`Super admin created: ${email}`);
  }
  // Link the account to Supabase Auth (best effort). The local scrypt hash
  // stays as a fallback: at first sign-in the legacy migration path verifies
  // it and links the account automatically if this step could not run.
  if (!isSupabaseConfigured()) {
    console.log('Supabase not configured — the account will be linked automatically at first sign-in.');
    console.log('Sign in at /auth, then open /staff.');
    return;
  }
  try {
    const admin = getAdminClient();
    let supabaseUserId = null;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } });
    if (created.error && created.error.code === 'email_exists') {
      const signIn = await getAuthClient().auth.signInWithPassword({ email, password });
      if (!signIn.error) supabaseUserId = signIn.data.user.id;
    } else if (!created.error) {
      supabaseUserId = created.data.user.id;
    }
    if (supabaseUserId) {
      const u = (await store.find('users', x => x.email === email))[0];
      if (u) await store.update('users', u.id, { supabaseId: supabaseUserId, passwordHash: null });
      console.log('Supabase Auth account linked.');
    } else {
      console.log('Supabase Auth account could not be linked now — it will be linked automatically at first sign-in.');
    }
  } catch (e) {
    console.log('Supabase Auth account could not be linked now — it will be linked automatically at first sign-in.');
  }
  console.log('Sign in at /auth, then open /staff.');
}

main().catch(e => { console.error('Bootstrap failed:', e.message); process.exit(1); });
