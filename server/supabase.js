// Namma Civic — Supabase clients (server-side only).
// Two separate clients, as the integration requires:
//   - getAuthClient(): publishable (anon) key — ONLY for password sign-in.
//     Never use it for admin work; never expose either key to the browser.
//   - getAdminClient(): secret (service-role) key — user administration and
//     protected database access (OTP challenges). Bypasses Row Level Security,
//     so it must never leave the server.
// Test seam: __setTestClients() replaces both clients in automated tests ONLY.
// Production code never calls it.
'use strict';
const { createClient } = require('@supabase/supabase-js');

let authClient = null;
let adminClient = null;
let testOverrides = null;

function buildClients() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const pub = (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
  const secret = (process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!url || !pub || !secret) return { authClient: null, adminClient: null };
  const opts = { auth: { autoRefreshToken: false, persistSession: false } };
  return {
    authClient: createClient(url, pub, opts),
    adminClient: createClient(url, secret, opts),
  };
}

function ensureBuilt() {
  if (authClient || adminClient) return;
  const built = buildClients();
  authClient = built.authClient;
  adminClient = built.adminClient;
}

function getAuthClient() {
  if (testOverrides && testOverrides.auth) return testOverrides.auth;
  ensureBuilt();
  return authClient;
}

function getAdminClient() {
  if (testOverrides && testOverrides.admin) return testOverrides.admin;
  ensureBuilt();
  return adminClient;
}

function isSupabaseConfigured() {
  return Boolean(getAuthClient() && getAdminClient());
}

function __setTestClients(clients) { testOverrides = clients || null; }
function __clearTestClients() { testOverrides = null; }

module.exports = { getAuthClient, getAdminClient, isSupabaseConfigured, __setTestClients, __clearTestClients };
