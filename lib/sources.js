'use strict';
/* Loads the merge sources (catalog.json, unassigned-batch2.json,
 * Serato library_index.json) from the parent mad-dope-record-pool dir. */
const fs = require('fs');
const path = require('path');

const POOL_DIR = process.env.MDRP_POOL_DIR || path.resolve(__dirname, '..', '..');
const INDEX_PATH = process.env.MDRP_LIBRARY_INDEX ||
  path.resolve(__dirname, '..', '..', '..', 'serato-m3u8', 'library_index.json');

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return fallback; }
}

function loadSources() {
  const catalog = readJson(path.join(POOL_DIR, 'catalog.json'), { approved: [] });
  const catalogApproved = new Map();
  for (const rec of catalog.approved || []) {
    if (rec.drive_id) catalogApproved.set(rec.drive_id, rec);
  }
  const batch2 = new Map();
  for (const rec of readJson(path.join(POOL_DIR, 'unassigned-batch2.json'), [])) {
    if (rec.drive_id) batch2.set(rec.drive_id, rec);
  }
  const indexByName = new Map();
  for (const t of readJson(INDEX_PATH, [])) {
    if (t.path) indexByName.set(path.basename(t.path), t);
  }
  return { catalogApproved, batch2, indexByName };
}

module.exports = { loadSources };
