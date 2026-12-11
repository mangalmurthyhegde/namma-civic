// Namma Civic — photo storage.
// Production (Vercel): photos live in a PRIVATE Supabase Storage bucket
// (default name `report-photos`, override with SUPABASE_STORAGE_BUCKET).
// Only the service-role key (server-side) can read/write it; the browser
// never gets a Storage URL. Files are served through /api/files/:name,
// which keeps its owner-or-staff auth check.
// Local dev without Supabase: photos fall back to the local uploads/
// directory, exactly as before. That fallback NEVER runs in production:
// it is reached only when no Supabase admin client exists, and on Vercel
// the admin client is always configured (SUPABASE_URL + SUPABASE_SECRET_KEY).
// EXIF/GPS stripping happens server-side (server/exif.js) BEFORE upload,
// in the report route — this module stores already-stripped bytes.
//
// Test seam: __setTestStorage() swaps in an in-memory store with identical
// semantics, in automated tests ONLY. Production code never calls it.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getAdminClient } = require('./supabase');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');

let testStorage = null;

function bucketName() {
  return (process.env.SUPABASE_STORAGE_BUCKET || 'report-photos').trim() || 'report-photos';
}

function isStorageConfigured() {
  return Boolean(getAdminClient());
}

function randomFileName(ext) {
  return `${crypto.randomBytes(12).toString('hex')}.${ext}`;
}

function extForMime(mime) {
  return mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp';
}

async function uploadPhoto(buffer, mime) {
  const name = randomFileName(extForMime(mime));
  if (testStorage) {
    await testStorage.upload(name, buffer, mime);
    return name;
  }
  const admin = getAdminClient();
  if (admin) {
    const { error } = await admin.storage.from(bucketName()).upload(name, buffer, {
      contentType: mime,
      upsert: false,
    });
    if (error) throw new Error(`Supabase Storage upload failed: ${error.message || 'unknown error'}`);
    return name;
  }
  // Local-dev fallback only (see header): Supabase Storage is not configured.
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buffer);
  return name;
}

// Returns { buffer, mime } or null when the file does not exist.
async function downloadPhoto(name) {
  const safe = path.basename(String(name || ''));
  if (!safe) return null;
  if (testStorage) return testStorage.download(safe);
  const admin = getAdminClient();
  if (admin) {
    const { data, error } = await admin.storage.from(bucketName()).download(safe);
    if (error || !data) return null;
    return { buffer: Buffer.from(await data.arrayBuffer()), mime: data.type || null };
  }
  // Local-dev fallback only (see header).
  const p = path.join(UPLOAD_DIR, safe);
  if (!fs.existsSync(p)) return null;
  return { buffer: fs.readFileSync(p), mime: null };
}

// In-memory store with identical semantics — automated tests ONLY.
function createMemoryStorage() {
  const files = new Map(); // name -> { buffer, mime }
  return {
    files,
    async upload(name, buffer, mime) {
      files.set(name, { buffer: Buffer.from(buffer), mime });
    },
    async download(name) {
      const f = files.get(name);
      return f ? { buffer: f.buffer, mime: f.mime } : null;
    },
  };
}

function __setTestStorage(storage) { testStorage = storage || null; }

module.exports = { uploadPhoto, downloadPhoto, isStorageConfigured, createMemoryStorage, __setTestStorage, UPLOAD_DIR };
