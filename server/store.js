// Namma Civic — data store.
//
// Two backends, one interface (all/get/insert/update/remove/find):
//   - Supabase Postgres — used when SUPABASE_URL + SUPABASE_SECRET_KEY are
//     set (production on Vercel). Tables are created by
//     supabase/migrations/003_app_tables.sql. Each row is stored as
//     { id, data jsonb, seq } where `data` holds the whole record exactly
//     as the app uses it; `seq` preserves insertion order. The users table
//     additionally mirrors tokenVersion in a real integer column (used by
//     JWT session invalidation). All access goes through the service-role
//     key (server-side only); RLS is on with no public policies.
//   - Local JSON files — the clearly-labelled dev fallback when Supabase
//     is not configured. The dev store starts EMPTY: no seed script, no
//     demo records. Used by local development and by the automated tests.
//
// Firebase (Admin SDK) is NOT implemented: firebaseConfigured()/mode()
// still report its presence honestly, but no data ever goes to Firebase.
//
// The interface is ASYNC (Supabase calls are network calls). Every caller
// awaits it. mode() stays synchronous. This build never fakes a backend:
// store.mode() reports honestly which backend is active.
//
// Test seam: __setBackendOverride('json' | 'supabase') forces a backend in
// automated tests ONLY (the test doubles install a fake Supabase client
// with no table access, so tests must use the JSON backend). Production
// code never calls it.
'use strict';
const fs = require('fs');
const path = require('path');
const { getAdminClient } = require('./supabase');

const DATA_DIR = path.join(__dirname, 'data');
const COLLECTIONS = ['users', 'reports', 'auditLog', 'invites', 'deletionRequests', 'infoRequests'];

// Collection name -> Postgres table.
const TABLE = {
  users: 'users',
  reports: 'reports',
  auditLog: 'audit_log',
  invites: 'invites',
  deletionRequests: 'deletion_requests',
  infoRequests: 'info_requests',
};

function firebaseConfigured() {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.FIREBASE_PROJECT_ID
  );
}

function supabaseEnvConfigured() {
  return Boolean((process.env.SUPABASE_URL || '').trim() && (process.env.SUPABASE_SECRET_KEY || '').trim());
}

let backendOverride = null;
function __setBackendOverride(v) {
  backendOverride = v || null;
}

function useSupabase() {
  if (backendOverride) return backendOverride === 'supabase';
  return supabaseEnvConfigured();
}

function mode() {
  if (useSupabase()) return 'supabase-postgres';
  if (firebaseConfigured()) return 'firebase (configured — see docs/firebase-setup.md for required setup)';
  return 'local-dev-store';
}

// ---------------------------------------------------------------------------
// Local JSON adapter (dev fallback). Directories are created lazily, only
// when this backend is actually used — never at import time, so requiring
// this module on Vercel's read-only filesystem cannot crash the function.
// ---------------------------------------------------------------------------
let jsonDirReady = false;
function ensureJsonDir() {
  if (!jsonDirReady) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    jsonDirReady = true;
  }
}
function filePath(name) { return path.join(DATA_DIR, `${name}.json`); }
function readJson(name) {
  const p = filePath(name);
  if (!fs.existsSync(p)) return [];
  try {
    const v = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function writeJson(name, rows) {
  fs.writeFileSync(filePath(name), JSON.stringify(rows, null, 2));
  return rows;
}

const jsonStore = {
  async all(name) {
    ensureJsonDir();
    return readJson(name);
  },
  async get(name, id) {
    ensureJsonDir();
    return readJson(name).find(r => r.id === id) || null;
  },
  async insert(name, row) {
    ensureJsonDir();
    const rows = readJson(name);
    rows.push(row);
    writeJson(name, rows);
    return row;
  },
  async update(name, id, patch) {
    ensureJsonDir();
    const rows = readJson(name);
    const i = rows.findIndex(r => r.id === id);
    if (i === -1) return null;
    rows[i] = { ...rows[i], ...patch, updatedAt: new Date().toISOString() };
    writeJson(name, rows);
    return rows[i];
  },
  async remove(name, id) {
    ensureJsonDir();
    writeJson(name, readJson(name).filter(r => r.id !== id));
  },
  async find(name, pred) {
    ensureJsonDir();
    return readJson(name).filter(pred);
  },
};

// ---------------------------------------------------------------------------
// Supabase Postgres adapter. Tables are small (a college project), so find()
// reads the table and filters in JS — identical semantics to the JSON store,
// no query translation, no silent behaviour change. `seq` keeps insertion
// order stable across instances.
// ---------------------------------------------------------------------------
function storeError(error) {
  const err = new Error(`Supabase store error: ${(error && error.message) || (error && error.code) || 'unknown error'}`);
  err.code = 'STORE_ERROR';
  return err;
}

function rowFromDb(name, dbRow) {
  const data = (dbRow && dbRow.data) || {};
  const row = { id: dbRow.id, ...data };
  if (name === 'users') {
    row.tokenVersion = typeof dbRow.token_version === 'number'
      ? dbRow.token_version
      : (typeof data.tokenVersion === 'number' ? data.tokenVersion : 0);
  }
  return row;
}

function rowToDb(name, row) {
  const { id, ...data } = row;
  const out = { id, data };
  if (name === 'users') {
    out.token_version = typeof row.tokenVersion === 'number' ? row.tokenVersion : 0;
  }
  return out;
}

const pgStore = {
  async all(name) {
    const { data, error } = await getAdminClient().from(TABLE[name]).select('*').order('seq', { ascending: true });
    if (error) throw storeError(error);
    return (data || []).map(r => rowFromDb(name, r));
  },
  async get(name, id) {
    const { data, error } = await getAdminClient().from(TABLE[name]).select('*').eq('id', id).maybeSingle();
    if (error) throw storeError(error);
    return data ? rowFromDb(name, data) : null;
  },
  async insert(name, row) {
    const { error } = await getAdminClient().from(TABLE[name]).insert(rowToDb(name, row));
    if (error) throw storeError(error);
    return row;
  },
  async update(name, id, patch) {
    const current = await pgStore.get(name, id);
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    const db = rowToDb(name, next);
    const changes = { data: db.data };
    if (name === 'users') changes.token_version = db.token_version;
    const { error } = await getAdminClient().from(TABLE[name]).update(changes).eq('id', id);
    if (error) throw storeError(error);
    return next;
  },
  async remove(name, id) {
    const { error } = await getAdminClient().from(TABLE[name]).delete().eq('id', id);
    if (error) throw storeError(error);
  },
  async find(name, pred) {
    const rows = await pgStore.all(name);
    return rows.filter(pred);
  },
};

// ---------------------------------------------------------------------------
// Dispatch — same method names, whichever backend is active.
// ---------------------------------------------------------------------------
function backend() {
  return useSupabase() ? pgStore : jsonStore;
}

async function all(name) { return backend().all(name); }
async function get(name, id) { return backend().get(name, id); }
async function insert(name, row) { return backend().insert(name, row); }
async function update(name, id, patch) { return backend().update(name, id, patch); }
async function remove(name, id) { return backend().remove(name, id); }
async function find(name, pred) { return backend().find(name, pred); }

module.exports = {
  COLLECTIONS, all, get, insert, update, remove, find, mode,
  firebaseConfigured, supabaseEnvConfigured, DATA_DIR, __setBackendOverride,
};
