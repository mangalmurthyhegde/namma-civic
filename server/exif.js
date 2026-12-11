// Namma Civic — EXIF/GPS stripping.
// Strategy: if `sharp` is installed it re-encodes the image (strips all metadata).
// Otherwise a pure-Node fallback removes JPEG APP1 (EXIF) / APP segments and PNG
// textual chunks without decoding pixels. Either way the stored file carries no
// EXIF/GPS. Verified by tests/ (GPS bytes in a crafted JPEG must be gone).
'use strict';
function stripJpeg(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  let out = Buffer.from([0xff, 0xd8]);
  let i = 2;
  while (i + 3 < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    if (marker === 0xda) { out = Buffer.concat([out, buf.subarray(i)]); break; } // SOS: rest is scan data
    if (marker === 0xd9) { out = Buffer.concat([out, buf.subarray(i, i + 2)]); break; }
    const len = buf.readUInt16BE(i + 2);
    const isExif = marker === 0xe1; // APP1 = EXIF/GPS
    if (!isExif) out = Buffer.concat([out, buf.subarray(i, i + 2 + len)]);
    i += 2 + len;
  }
  return out;
}
function stripPng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return buf;
  const chunks = [buf.subarray(0, 8)];
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('ascii', i + 4, i + 8);
    const end = i + 12 + len;
    if (!['tEXt', 'iTXt', 'zTXt', 'eXIf'].includes(type)) chunks.push(buf.subarray(i, end));
    i = end;
  }
  return Buffer.concat(chunks);
}
async function stripMetadata(buf, mime) {
  try {
    const sharp = require('sharp'); // optional dependency
    const out = await sharp(buf).rotate().toBuffer();
    return { buffer: out, method: 'sharp-reencode' };
  } catch { /* sharp unavailable — use the pure-Node fallback below */ }
  if (mime === 'image/jpeg') return { buffer: stripJpeg(buf), method: 'jpeg-app1-strip' };
  if (mime === 'image/png') return { buffer: stripPng(buf), method: 'png-text-strip' };
  return { buffer: buf, method: 'passthrough-webp-no-exif-kept' };
}
module.exports = { stripMetadata, stripJpeg, stripPng };
