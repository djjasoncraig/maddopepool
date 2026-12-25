'use strict';
/*
 * ============================================================
 *  UPLOAD STORAGE — the ONE swappable module.
 * ============================================================
 *  Member-uploaded audio files are stored through this module
 *  and nowhere else. Today's implementation is LOCAL DISK
 *  (the app's uploads/ folder).
 *
 *  FREE-TIER CAVEAT: free hosts (e.g. Render free) wipe the
 *  local filesystem on every restart / spin-down / redeploy,
 *  so locally stored uploads do not survive there.
 *
 *  TO MAKE UPLOADS PERMANENT, swap this module's internals for
 *  a Google Drive implementation (upload into the MAD DOPE
 *  RECORD POOL Drive folder, return the Drive file id as the
 *  stored name, and have url()/stream resolution point at the
 *  Drive direct-download URL). The catalog already treats Drive
 *  files as first-class tracks, so nothing else in the app
 *  needs to change. Drive upload needs OAuth / service-account
 *  credentials for Jason's Google account, which is why the
 *  local implementation ships as the default.
 *
 *  Interface:
 *    save(tempPath, originalName) -> storedName (string)
 *    remove(storedName)           -> void (best effort)
 *    url(storedName)              -> public URL path for playback/download
 *    localDir()                   -> directory served at /media (local impl)
 * ============================================================
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function save(tempPath, originalName) {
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
  fs.unlink(path.join(UPLOAD_DIR, storedName), () => {});
}

function url(storedName) {
  return `/media/${encodeURIComponent(storedName)}`;
}

function localDir() { return UPLOAD_DIR; }

module.exports = { save, remove, url, localDir, KIND: 'local-disk' };
