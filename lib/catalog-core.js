'use strict';
/*
 * MAD DOPE RECORD POOL — catalog merge + screening core.
 * Shared by scripts/seed.js (initial seed) and the server's Sync Library
 * action (re-scan of the Drive folder). Pure functions, no I/O.
 *
 * Sources merged, in priority order:
 *   1. catalog.json "approved" entries (keyed by drive_id) — richest metadata
 *   2. unassigned-batch2.json entries (keyed by drive_id) — researched
 *      artist / genre / region assignments
 *   3. Serato library_index.json (keyed by filename) — artist/title/genre/
 *      bpm/key/year/duration
 *   4. Filename parsing ("Artist - Title.ext")
 *
 * Screening (Jason's rules) is applied to everything that reaches the
 * public catalog: no UTEP, no drops, no sound FX, nothing under 60 seconds.
 */

const REGION_MAP = {
  'drake': 'North America', 'kendrick lamar': 'North America', 'j. cole': 'North America',
  'jay-z': 'North America', 'kanye west': 'North America', 'ye': 'North America',
  'bad bunny': 'North America', 'daddy yankee': 'North America', 'anuel aa': 'North America',
  'rauw alejandro': 'North America', 'farruko': 'North America',
  'shakira': 'South America', 'j balvin': 'South America', 'karol g': 'South America',
  'maluma': 'South America', 'feid': 'South America',
  'bts': 'Asia', 'blackpink': 'Asia', 'psy': 'Asia',
  'daft punk': 'Europe', 'calvin harris': 'Europe', 'david guetta': 'Europe',
  'avicii': 'Europe', 'swedish house mafia': 'Europe', 'martin garrix': 'Europe',
  'tiësto': 'Europe', 'tiesto': 'Europe', 'dua lipa': 'Europe', 'ed sheeran': 'Europe',
  'adele': 'Europe', 'one direction': 'Europe', 'abba': 'Europe', '10cc': 'Europe',
  'kygo': 'Europe',
  'black coffee': 'Africa', 'burna boy': 'Africa', 'wizkid': 'Africa', 'tems': 'Africa',
  'uncle waffles': 'Africa', 'kabza de small': 'Africa',
  'tame impala': 'Australia', 'ac/dc': 'Australia', 'sia': 'Australia',
  'the weeknd': 'North America', 'justin bieber': 'North America', 'ariana grande': 'North America',
  'taylor swift': 'North America', 'beyoncé': 'North America', 'beyonce': 'North America',
  'rihanna': 'North America', 'eminem': 'North America', 'snoop dogg': 'North America',
  'ice cube': 'North America', '2pac': 'North America', 'the notorious b.i.g.': 'North America',
  'nas': 'North America', 'missy elliott': 'North America', 'mariah carey': 'North America',
  'michael jackson': 'North America', 'prince': 'North America', 'madonna': 'North America',
  'britney spears': 'North America', '*nsync': 'North America', 'backstreet boys': 'North America',
  'metallica': 'North America', 'nirvana': 'North America', 'linkin park': 'North America',
  'green day': 'North America', 'blink-182': 'North America', '+44': 'North America',
  '112': 'North America', '10,000 maniacs': 'North America', 'kaytranada': 'North America',
  '2 chainz': 'North America', "'til tuesday": 'North America', 'til tuesday': 'North America'
};

function regionFor(artist, genre, subgenre) {
  const a = (artist || '').toLowerCase().trim();
  if (a && REGION_MAP[a]) return REGION_MAP[a];
  for (const k of Object.keys(REGION_MAP)) {
    if (k && a.includes(k)) return REGION_MAP[k];
  }
  if (subgenre === 'Amapiano' || genre === 'Amapiano' || genre === 'Afrobeats') return 'Africa';
  if (['Hip-Hop', 'R&B', 'Top 40', 'Pop', 'Rock', 'Country', 'Latin', 'Dance', 'Electronic'].includes(genre)) {
    return 'North America';
  }
  return 'Unassigned';
}

/* Jason, Dec 25: BPMs at the nearest whole number — no decimals. */
function normalizeBpm(bpm) {
  if (bpm === null || bpm === undefined || bpm === '') return '';
  const n = parseFloat(bpm);
  return isNaN(n) ? String(bpm).trim() : String(Math.round(n));
}

function cleanDirty(name) {
  const n = (name || '').toLowerCase();
  if (n.includes('dirty')) return 'Dirty';
  if (n.includes('clean')) return 'Clean';
  return '';
}

function versionType(name) {
  const n = (name || '').toLowerCase();
  if (n.includes('intro')) return 'Intro';
  if (n.includes('extended')) return 'Extended';
  if (n.includes('short edit') || n.includes('short')) return 'Short Edit';
  if (n.includes('remix')) return 'Remix';
  if (n.includes('edit')) return 'Edit';
  return 'Original';
}

function subgenreFor(indexTrack, name) {
  const g = (indexTrack && indexTrack.genre) || '';
  const y = (indexTrack && indexTrack.year) || '';
  const n = (name || '').toLowerCase();
  if (n.includes('amapiano')) return 'Amapiano';
  if (n.includes('reggaeton')) return 'Reggaeton';
  if (n.includes('dembow')) return 'Dembow';
  if (n.includes('tech house')) return 'Tech House';
  if (n.includes('afro house')) return 'Afro House';
  const yi = parseInt(y, 10);
  if (g === 'Hip-Hop' && yi >= 1990 && yi <= 1999) return '90s';
  if (g === 'Hip-Hop' && n.includes('west coast')) return 'West Coast';
  if (g === 'Hip-Hop' && n.includes('trap')) return 'Trap';
  return '';
}

/* Serato index duration strings look like "03:51.76" */
function durToSec(d) {
  if (!d) return 0;
  const parts = String(d).split(':');
  if (parts.length !== 2) return 0;
  const s = parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  return isNaN(s) ? 0 : s;
}

function parseFilename(name) {
  const base = String(name || '').replace(/\.(mp3|m4a|flac|wav)$/i, '');
  if (base.includes(' - ')) {
    const idx = base.indexOf(' - ');
    return { artist: base.slice(0, idx).trim(), title: base.slice(idx + 3).trim() };
  }
  return { artist: '', title: base.trim() };
}

/* Jason's screening rules. Returns a reason string, or null if approved. */
function screenReason(rec) {
  const blob = `${rec.artist} ${rec.title} ${rec.name}`.toLowerCase();
  const genre = (rec.genre || '').trim().toLowerCase();
  if (blob.includes('utep')) return 'UTEP';
  if (['sound fx', 'sound effects', 'fx', 'dj drops', 'drops'].includes(genre)) return 'Sound FX genre';
  if (rec.duration_sec && rec.duration_sec < 60) return 'Under 60 seconds (drops/FX screen)';
  if (/\bsfx\b/.test(blob) || /\bfx\b/.test(blob) || blob.includes('sound effect')) return 'SFX';
  // Sound-effect library sources — stock SFX, never songs.
  if (blob.includes('epic stock media') || blob.includes('field + foley') ||
      blob.includes('pse for splice') || blob.includes('sound effects library')) return 'SFX library';
  if (blob.includes('whoosh') || blob.includes('oneshot') || blob.includes('one shot') ||
      blob.includes('downsweep') || blob.includes('upsweep')) return 'SFX';
  // DJ drops / voice clips (Jason, Dec 25: "Take those drops out").
  if (blob.includes('power voice')) return 'DJ drop';
  if (blob.includes('edwards') && /(drop|take|voice)/.test(blob)) return 'DJ drop';
  // Name-based drop/chant rules only fire when the length is short or
  // unknown, so real songs like "Bass Drop" (full-length edit) stay.
  const shortOrUnknown = !rec.duration_sec || rec.duration_sec < 60;
  if (shortOrUnknown && /\bdrop\b/.test(blob)) return 'DJ drop';
  if (shortOrUnknown && /\bchant\b/.test(blob)) return 'Chant/utility clip';
  // No known duration, tiny file, no genre — a clip, not a song.
  if (!rec.duration_sec && rec.size_mb != null && rec.size_mb <= 0.3 && !genre) {
    return 'Clip/FX (too small to be a song)';
  }
  return null;
}

/*
 * Build the public catalog from a Drive folder listing.
 * driveFiles: [{id, name, mimeType, size, createdTime, webViewLink}]
 * sources: { catalogApproved: Map<drive_id, rec>, batch2: Map<drive_id, rec>,
 *            indexByName: Map<basename, indexTrack> }
 * Returns { tracks: [...], excluded: [{name, reason}] }
 */
function buildCatalog(driveFiles, sources) {
  const { catalogApproved, batch2, indexByName } = sources;
  const tracks = [];
  const excluded = [];

  for (const f of driveFiles) {
    if (!f.mimeType || !f.mimeType.startsWith('audio/')) continue;
    const name = f.name;
    const cat = catalogApproved.get(f.id);
    const b2 = batch2.get(f.id);
    const idx = indexByName.get(name);

    let artist = '';
    let title = '';
    let genre = '';
    let subgenre = '';
    let bpm = '';
    let key = '';
    let year = '';
    let duration = 0;
    let region = '';

    if (cat) {
      artist = (cat.artist || '').trim();
      title = (cat.title || '').trim();
      genre = cat.genre || '';
      subgenre = cat.subgenre || '';
      bpm = cat.bpm || '';
      key = cat.key || '';
      year = cat.year || '';
      duration = cat.duration_sec || 0;
      region = cat.region || '';
    }
    if (idx) {
      artist = artist || (idx.artist || '').trim();
      title = title || (idx.title || '').trim();
      genre = genre || idx.genre || '';
      bpm = bpm || idx.bpm || '';
      key = key || idx.key || '';
      year = year || idx.year || '';
      duration = duration || durToSec(idx.dur);
    }
    if (b2) {
      // Researched assignments win for artist/genre/region when present.
      if (b2.artist) artist = b2.artist;
      if (b2.genre) genre = b2.genre;
      if (b2.region) region = b2.region;
    }
    if (!artist || !title) {
      const p = parseFilename(name);
      artist = artist || p.artist;
      title = title || p.title;
    }
    if (!subgenre) subgenre = subgenreFor(idx, name);
    if (!region || region === 'Unassigned') {
      const r = regionFor(artist, genre, subgenre);
      if (r !== 'Unassigned') region = r;
      else if (!region) region = 'Unassigned';
    }

    const rec = {
      id: f.id,
      name,
      artist,
      title,
      genre,
      subgenre,
      bpm: normalizeBpm(bpm),
      key: key || '',
      year: year || '',
      duration_sec: duration,
      clean_dirty: cleanDirty(name),
      version: versionType(name),
      size_mb: f.size ? Math.round((parseInt(f.size, 10) / 1048576) * 10) / 10 : null,
      drive_id: f.id,
      drive_link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
      region,
      created_time: f.createdTime || '',
      source: 'drive',
      uploaded_by: ''
    };

    const reason = screenReason(rec);
    if (reason) excluded.push({ name, reason });
    else tracks.push(rec);
  }

  tracks.sort((a, b) =>
    (a.artist || '').toLowerCase().localeCompare((b.artist || '').toLowerCase()) ||
    (a.title || '').toLowerCase().localeCompare((b.title || '').toLowerCase()));
  return { tracks, excluded };
}

function directDownloadUrl(driveId) {
  return `https://drive.usercontent.google.com/download?id=${driveId}&export=download`;
}

module.exports = { buildCatalog, screenReason, regionFor, parseFilename, directDownloadUrl, durToSec, normalizeBpm };
