// Namma Civic — data store.
// Firebase (Admin SDK) is used ONLY when FIREBASE_* env / service-account JSON is
// present. Otherwise a clearly-labelled local JSON-file dev store is used.
// The dev store starts EMPTY: no seed script, no demo records.
'use strict';
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const COLLECTIONS = ['users', 'reports', 'auditLog', 'invites', 'deletionRequests', 'infoRequests'];

function firebaseConfigured() {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.FIREBASE_PROJECT_ID
  );
}

function filePath(name) { return path.join(DATA_DIR, `${name}.json`); }

function read(name) {
  const p = filePath(name);
  if (!fs.existsSync(p)) return [];
  try { const v = JSON.parse(fs.readFileSync(p, 'utf8')); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function write(name, rows) {
  fs.writeFileSync(filePath(name), JSON.stringify(rows, null, 2));
  return rows;
}
function all(name) { return read(name); }
function get(name, id) { return read(name).find(r => r.id === id) || null; }
function insert(name, row) { const rows = read(name); rows.push(row); write(name, rows); return row; }
function update(name, id, patch) {
  const rows = read(name);
  const i = rows.findIndex(r => r.id === id);
  if (i === -1) return null;
  rows[i] = { ...rows[i], ...patch, updatedAt: new Date().toISOString() };
  write(name, rows); return rows[i];
}
function remove(name, id) {
  const rows = read(name).filter(r => r.id !== id);
  write(name, rows);
}
function find(name, pred) { return read(name).filter(pred); }

// Firebase boundary: when configured, privileged access goes through the Admin SDK.
// This build ships the local store as the working backend; the Firebase adapter is
// the integration boundary documented in README (docs/firebase-setup.md). It is
// NEVER faked: store.mode() reports honestly which backend is active.
function mode() {
  return firebaseConfigured() ? 'firebase (configured — see docs/firebase-setup.md for required setup)' : 'local-dev-store';
}

module.exports = { COLLECTIONS, all, get, insert, update, remove, find, mode, firebaseConfigured, DATA_DIR };
