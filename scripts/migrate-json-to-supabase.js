// Namma Civic — one-time JSON -> Supabase migration (run on YOUR data).
// Copies every row from server/data/*.json into the Supabase Postgres
// tables created by supabase/migrations/003_app_tables.sql, and uploads
// any files in uploads/ into the private `report-photos` Storage bucket
// under their existing names (report photoPath values stay valid).
//
// Usage (from the project root, after running 003 in the Supabase SQL
// Editor and setting SUPABASE_URL + SUPABASE_SECRET_KEY in .env.local):
//   node scripts/migrate-json-to-supabase.js
//
// Safety: rows whose id already exists in Postgres are SKIPPED (never
// overwritten), so re-running is safe. Back up server/data/*.json first.
// The local JSON store currently holds no real accounts (test runs leave
// it empty), so for a fresh deploy this script normally copies 0 rows —
// that is expected, not an error.
'use strict';
require('dotenv').config();
require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const store = require('../server/store');
const storage = require('../server/storage');

const DATA_DIR = path.join(__dirname, '..', 'server', 'data');
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
const COLLECTIONS = ['users', 'reports', 'auditLog', 'invites', 'deletionRequests', 'infoRequests'];

async function main() {
  if (store.mode() !== 'supabase-postgres') {
    console.error('Supabase store is not active. Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local first, then run supabase/migrations/003_app_tables.sql in the Supabase SQL Editor.');
    process.exit(1);
  }
  let copied = 0, skipped = 0;
  for (const name of COLLECTIONS) {
    const file = path.join(DATA_DIR, `${name}.json`);
    if (!fs.existsSync(file)) { console.log(`${name}: no file, skipped`); continue; }
    let rows = [];
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      rows = Array.isArray(v) ? v : [];
    } catch {
      console.log(`${name}: unreadable file, skipped`);
      continue;
    }
    for (const row of rows) {
      const existing = await store.get(name, row.id);
      if (existing) { skipped++; continue; }
      await store.insert(name, row);
      copied++;
    }
    console.log(`${name}: ${rows.length} rows in file`);
  }
  // Uploads: copy local files into the bucket under the same name.
  let uploaded = 0;
  if (fs.existsSync(UPLOAD_DIR)) {
    for (const file of fs.readdirSync(UPLOAD_DIR)) {
      const p = path.join(UPLOAD_DIR, file);
      if (!fs.statSync(p).isFile()) continue;
      const buf = fs.readFileSync(p);
      const mime = file.endsWith('.png') ? 'image/png' : file.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      // The Storage adapter generates its own random name; for migration we
      // need the original name, so upload via the admin client directly.
      const { getAdminClient } = require('../server/supabase');
      const bucket = (process.env.SUPABASE_STORAGE_BUCKET || 'report-photos').trim() || 'report-photos';
      const { error } = await getAdminClient().storage.from(bucket).upload(file, buf, { contentType: mime, upsert: true });
      if (error) { console.error(`upload ${file} failed: ${error.message}`); continue; }
      uploaded++;
    }
  }
  console.log(`Done. Rows copied: ${copied}, skipped (already present): ${skipped}, files uploaded: ${uploaded}.`);
  console.log('Keep the backup of server/data/*.json until you have verified the deployed site.');
}

main().catch(e => { console.error('Migration failed:', e.message); process.exit(1); });
