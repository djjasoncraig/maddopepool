'use strict';
/*
 * Seeds data/tracks.json from the real pool:
 *   fresh Drive folder listing  +  catalog.json  +  unassigned-batch2.json
 *   + Serato library_index.json, with Jason's screening rules applied.
 * Run:  node scripts/seed.js
 */
const { scanDriveFolder } = require('../lib/drive-scan');
const { loadSources } = require('../lib/sources');
const { buildCatalog } = require('../lib/catalog-core');
const store = require('../lib/store');

(async () => {
  console.log('Scanning Drive folder…');
  const files = await scanDriveFolder();
  console.log(`Drive folder items: ${files.length}`);
  const sources = loadSources();
  console.log(`Sources: ${sources.catalogApproved.size} catalog records, ` +
    `${sources.batch2.size} researched assignments, ${sources.indexByName.size} index tracks`);
  const { tracks, excluded } = buildCatalog(files, sources);

  // Preserve any member uploads already in the store.
  const existing = store.load('tracks.json', { tracks: [] });
  const uploads = (existing.tracks || []).filter(t => t.source === 'upload');

  const meta = {
    lastUpdated: new Date().toISOString(),
    driveCount: tracks.length,
    uploadCount: uploads.length,
    screenedOut: excluded.length
  };
  store.save('tracks.json', { tracks: [...tracks, ...uploads], meta });
  console.log(`Seeded ${tracks.length} Drive tracks (+${uploads.length} uploads preserved).`);
  console.log(`Screened out ${excluded.length}:`);
  const byReason = {};
  for (const e of excluded) byReason[e.reason] = (byReason[e.reason] || 0) + 1;
  for (const [r, c] of Object.entries(byReason)) console.log(`  ${c} × ${r}`);
})().catch(e => { console.error(e.message); process.exit(1); });
