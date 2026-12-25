'use strict';
/*
 * Scans the MAD DOPE RECORD POOL Google Drive folder using the hatch
 * Google Workspace CLI and returns the file list. Used by the seeder and
 * by the in-app Sync Library action.
 *
 * On a production host without this CLI, set MDRP_DRIVE_SCAN_CMD to any
 * command that prints the same JSON shape ({files:[...]} pages) — or
 * replace this module with a Drive API call using a service account.
 */
const { execFile } = require('child_process');

const FOLDER_ID = process.env.MDRP_DRIVE_FOLDER_ID || '1Zq63xlxJQ14ivRmxGB-0M9_NuX9x_TfY';
const CLI = process.env.MDRP_GWS_CLI || '/opt/hatch/bin/hatch_gws_cli';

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

function scanDriveFolder() {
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

module.exports = { scanDriveFolder, FOLDER_ID };
