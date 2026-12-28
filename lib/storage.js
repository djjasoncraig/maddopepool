'use strict';
/*
 * ============================================================
 *  UPLOAD STORAGE — the ONE swappable module.
 * ============================================================
 *  Member-uploaded audio files are stored through this module
 *  and nowhere else. Two modes:
 *
 *  DRIVE MODE (preferred): when the GOOGLE_SERVICE_ACCOUNT_JSON
 *  env var holds a Google service-account key, uploads go
 *  straight into the MAD DOPE RECORD POOL Drive folder
 *  (MDRP_DRIVE_FOLDER_ID) and the stored name is "drive:<id>".
 *  Playback/download of those files is proxied by the server
 *  with the service account's credentials (driveFetch), so the
 *  files never need public links of their own. The service
 *  account must be shared as Editor on the Drive folder.
 *
 *  LOCAL MODE (fallback): files land on the app's local disk
 *  (uploads/). On free hosts that disk is wiped on restart /
 *  spin-down / redeploy, so local uploads are not permanent.
 *
 *  Interface:
 *    save(tempPath, originalName) -> storedName (async)
 *    remove(storedName)           -> void (best effort)
 *    url(storedName)              -> public URL path (local mode only)
 *    isDrive(storedName)          -> bool
 *    driveFetch(fileId, range)    -> authenticated Drive media fetch
 *    localDir()                   -> directory served at /media
 * ============================================================
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* ---------------- Google Drive mode ----------------
 * Preferred: OAuth as Jason himself (GOOGLE_CLIENT_ID +
 * GOOGLE_CLIENT_SECRET + GOOGLE_REFRESH_TOKEN env vars, minted
 * once through /api/drive/connect). Uploads are then Jason's own
 * files in his own folder — no service-account quota traps.
 * Fallback: a service-account key in GOOGLE_SERVICE_ACCOUNT_JSON. */
const DRIVE_FOLDER = process.env.MDRP_DRIVE_FOLDER_ID || '1Zq63xlxJQ14ivRmxGB-0M9_NuX9x_TfY';
const OAUTH = {
  id: process.env.GOOGLE_CLIENT_ID || '',
  secret: process.env.GOOGLE_CLIENT_SECRET || '',
  refresh: process.env.GOOGLE_REFRESH_TOKEN || ''
};
let sa = null;
try {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) sa = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
} catch (e) { sa = null; }
const oauthEnabled = !!(OAUTH.id && OAUTH.secret && OAUTH.refresh);
const driveEnabled = oauthEnabled || !!(sa && sa.client_email && sa.private_key);

let tokenCache = { token: '', exp: 0 };
function b64url(data) {
  return Buffer.from(data).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function driveToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60000) return tokenCache.token;
  let j;
  if (oauthEnabled) {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: OAUTH.id, client_secret: OAUTH.secret,
        refresh_token: OAUTH.refresh, grant_type: 'refresh_token'
      })
    });
    if (!r.ok) throw new Error(`Drive sign-in failed (${r.status})`);
    j = await r.json();
  } else {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = b64url(JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/drive',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now, exp: now + 3600
    }));
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claim}`);
    const jwt = `${header}.${claim}.${b64url(signer.sign(sa.private_key))}`;
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt
      })
    });
    if (!r.ok) throw new Error(`Drive sign-in failed (${r.status})`);
    j = await r.json();
  }
  tokenCache = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tokenCache.token;
}

async function driveSave(tempPath, originalName) {
  const token = await driveToken();
  const boundary = 'mdrp' + crypto.randomUUID().replace(/-/g, '');
  const meta = JSON.stringify({ name: String(originalName || 'track.mp3'), parents: [DRIVE_FOLDER] });
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
    `--${boundary}\r\nContent-Type: audio/mpeg\r\n\r\n`);
  const body = Buffer.concat([head, fs.readFileSync(tempPath), Buffer.from(`\r\n--${boundary}--`)]);
  const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body
  });
  if (!r.ok) throw new Error(`Drive upload failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  fs.unlink(tempPath, () => {});
  return 'drive:' + j.id;
}

async function driveRemove(fileId) {
  try {
    const token = await driveToken();
    await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true })
    });
  } catch (e) { /* best effort */ }
}

async function driveFetch(fileId, rangeHeader) {
  const token = await driveToken();
  const headers = { Authorization: `Bearer ${token}` };
  if (rangeHeader) headers.Range = rangeHeader;
  return fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers });
}

/* ---------------- shared interface ---------------- */
function isDrive(storedName) {
  return typeof storedName === 'string' && storedName.startsWith('drive:');
}

async function save(tempPath, originalName) {
  if (driveEnabled) return driveSave(tempPath, originalName);
  const safe = String(originalName || 'track.mp3').replace(/[^\w.\- ]+/g, '_');
  const storedName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safe}`;
  const dest = path.join(UPLOAD_DIR, storedName);
  try {
    fs.renameSync(tempPath, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(tempPath, dest); // temp dir on another filesystem
    fs.unlinkSync(tempPath);
  }
  return storedName;
}

function remove(storedName) {
  if (!storedName) return;
  if (isDrive(storedName)) { driveRemove(storedName.slice(6)); return; }
  fs.unlink(path.join(UPLOAD_DIR, storedName), () => {});
}

function url(storedName) {
  if (isDrive(storedName)) return ''; // Drive uploads stream via /api/stream, never a public URL
  return `/media/${encodeURIComponent(storedName)}`;
}

function localDir() { return UPLOAD_DIR; }

/* Authenticated Drive API GET returning parsed JSON — used by the
 * library scanner (lib/drive-scan) to list the pool folder. */
async function driveApiJson(url) {
  const token = await driveToken();
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Drive API ' + r.status + ' ' + ((j.error && j.error.message) || ''));
  return j;
}

module.exports = { save, remove, url, localDir, isDrive, driveFetch, driveEnabled, driveApiJson };
