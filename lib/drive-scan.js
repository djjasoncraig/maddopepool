'use strict';
/*
 * Scans the MAD DOPE RECORD POOL Google Drive folder and returns the
 * file list. Used by the seeder and by the in-app Sync Library action.
 *
 * Preferred route: the Google Drive API through lib/storage's
 * authenticated helper (the site's OAuth connection) — this is what
 * works on the hosted site. Fallback: the hatch Google Workspace CLI,
 * which only exists on FRIDAY's own machine (local seed runs); on the
 * hosted server that binary is absent, so the API route serves
 * production.
 */
const { execFile } = require('child_process');
const { driveApiJson, driveEnabled } = require('./storage');

const FOLDER_ID = process.env.MDRP_DRIVE_FOLDER_ID || '1Zq63xlxJQ14ivRmxGB-0M9_NuX9x_TfY';
const CLI = process.env.MDRP_GWS_CLI || '/opt/hatch/bin/hatch_gws_cli';

/* ---------------- Drive API route ---------------- */
async function scanViaApi() {
  const files = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      q: `'${FOLDER_ID}' in parents and trashed = false`,
      fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,shared),nextPageToken',
      pageSize: '1000'
    });
    if (pageToken) params.set('pageToken', pageToken);
    let j;
    try {
      j = await driveApiJson('https://www.googleapis.com/drive/v3/files?' + params.toString());
    } catch (e) {
      throw new Error('Drive scan failed: ' + e.message);
    }
    if (Array.isArray(j.files)) files.push(...j.files);
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  if (!files.length) throw new Error('Drive scan returned no files');
  return files;
}

/* ---------------- CLI fallback (local seed runs) ---------------- */
/* The CLI prints one pretty-printed JSON object per page; decode them all. */
function decodePages(text) {
  const files = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && text[i] !== '{' && text[i] !== '[') i++;
    if (i >= n) break;
    // brace-match one JSON value, string-aware
    let depth = 0, inStr = false, esc = false, start = i;
    for (; i < n; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) { i++; break; }
      }
    }
    try {
      const obj = JSON.parse(text.slice(start, i));
      if (obj && Array.isArray(obj.files)) files.push(...obj.files);
    } catch (e) { /* skip unparseable chunk */ }
  }
  return files;
}

function scanViaCli() {
  return new Promise((resolve, reject) => {
    const params = JSON.stringify({
      q: `'${FOLDER_ID}' in parents and trashed=false`,
      fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink,shared),nextPageToken',
      pageSize: 1000
    });
    execFile(CLI, ['drive', 'files', 'list', '--params', params, '--page-all', '--page-limit', '30', '--format', 'json'],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`Drive scan failed: ${stderr || err.message}`));
        const files = decodePages(stdout);
        if (!files.length) return reject(new Error('Drive scan returned no files'));
        resolve(files);
      });
  });
}

async function scanDriveFolder() {
  if (driveEnabled) return scanViaApi();
  return scanViaCli();
}

module.exports = { scanDriveFolder, FOLDER_ID };
