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
 * public catalog: no UTEP, no drops, no sound FX, nothing under 60 seconds,
 * nothing over 15 minutes.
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
  '2 chainz': 'North America', "'til tuesday": 'North America', 'til tuesday': 'North America',
  'goapele': 'North America', 'james brown': 'North America', 'cobra starship': 'North America',
  'clivilles': 'North America', '2 in a room': 'North America', '2kbaby': 'North America',
  '4b': 'North America', 'barry hendrixx': 'North America', 'clavo': 'North America',
  'djschreach561': 'North America', 'fatman scoop': 'North America',
  '20th century steel band': 'Europe', 'cloonee': 'Europe', 'troyboi': 'Europe',
  'dom dolla': 'Australia'
};

/* Per-track region placements (drive_id) for tracks whose artist field
   can't carry the answer — filename artifacts and one-off edits.
   Jason, Dec 25: nothing sits in Unassigned; everything gets placed. */
const TRACK_REGION_OVERRIDES = {
  '1K-nie4-RgoE93XnQhi4h9NmzBaxo-3Oy': 'Europe',        // Last Christmas (Wham!, UK) halftime edit
  '17u-DjhB7Erzu_3lQ2MTNJuhqrQHUfj-Q': 'North America', // Walk It Out (Unk, Atlanta) transition edit
  '1DhMZJVMiW7tAdoFwUuG4lApHzd_WXdPu': 'North America', // The Weeknd track, artist field is a track number
  '1DsIYi9n24AAybnMH05VTPiFwK8vyn1uW': 'North America', // Cobra Starship (NYC), artist field is a track number
  '1mc-eID0zjhMhnvHye_re11RSBoEhMOdG': 'Europe',        // Fox theme, David Puentez (Germany) edit
  '16PAA4oyLoyduz1qoEEO0FvbC2XYN-Typ': 'North America'  // Shrek Rave / Wii dub edit — US pool edit, placed by fallback rule
};

/* North America areas (Jason, Dec 25: East Coast, West Coast, South,
   Midwest — that's it). Keyed by lead artist. Canadian / Mexican /
   Caribbean and unknown artists get no area — they still live under
   North America itself, just not under an area. */
const AREAS = ['East Coast', 'West Coast', 'South', 'Midwest'];
const AREA_MAP = {
  // East Coast
  '50 cent': 'East Coast', 'a tribe called quest': 'East Coast', 'aaliyah': 'East Coast',
  '6ix9ine': 'East Coast', 'a$ap rocky': 'East Coast', 'a$ap ferg': 'East Coast',
  'a$ap mob': 'East Coast', 'the notorious b.i.g.': 'East Coast', 'the roots': 'East Coast',
  '2 in a room': 'East Coast', 'aaron hall': 'East Coast', 'a boogie wit da hoodie': 'East Coast',
  'fatman scoop': 'East Coast', 'method man & redman': 'East Coast', 'the 45 king': 'East Coast',
  'lola brooke': 'East Coast', 'new kids on the block': 'East Coast', "'til tuesday": 'East Coast',
  '10,000 maniacs': 'East Coast', 'jay-z': 'East Coast', 'lil uzi vert': 'East Coast',
  'sombr': 'East Coast', 'shaboozey': 'East Coast', 'clavo': 'East Coast',
  '@djglo410': 'East Coast', 'aaron frazer': 'East Coast', 'clivilles & cole': 'East Coast',
  '4b': 'East Coast',
  // West Coast
  '2pac': 'West Coast', '213': 'West Coast', '310babii': 'West Coast', '3x krazy': 'West Coast',
  'a lighter shade of brown': 'West Coast', 'aalon': 'West Coast', 'ac slater': 'West Coast',
  'ad': 'West Coast', 'blackbear': 'West Coast', 'blueface': 'West Coast', 'doja cat': 'West Coast',
  'goapele': 'West Coast', 'ohgeesy': 'West Coast', 'shoreline mafia': 'West Coast',
  'snoop dogg': 'West Coast', 'steve lacy': 'West Coast', 'wc': 'West Coast', '3t': 'West Coast',
  '+44': 'West Coast', '(hed) p.e.': 'West Coast', 'a taste of honey': 'West Coast',
  'a lot like birds': 'West Coast', 'ashe': 'West Coast', 'bing crosby': 'West Coast',
  'benson boone': 'West Coast', 'bruno mars': 'West Coast', '702': 'West Coast',
  '3oh!3': 'West Coast', 'nate smith': 'West Coast', 'lp giobbi': 'West Coast', 'lil vada': 'West Coast',
  // South
  '112': 'South', '21 savage': 'South', '2 chainz': 'South', '2 live crew': 'South',
  '69 boyz': 'South', '95 south': 'South', '12 gauge': 'South', '2 pistols': 'South',
  '504 boyz': 'South', '5th ward weebie': 'South', '803 fresh': 'South', '8ball & mjg': 'South',
  'crime mob': 'South', 'dababy': 'South', 'duke deuce': 'South', 'flo rida': 'South',
  'hilary duff': 'South', 'justin timberlake': 'South', 'k. michelle': 'South', 'lil jon': 'South',
  'lil yachty': 'South', 'rick ross': 'South', 'boosie badazz': 'South', 'james brown': 'South',
  '.38 special': 'South', '3 doors down': 'South', 'a day to remember': 'South', 'issues': 'South',
  '*nsync': 'South', 'britney spears': 'South', 'taylor swift': 'South', 'aaron watson': 'South',
  'barry hendrixx': 'South', 'a.b. quintanilla': 'South', '2kbaby': 'South', '4batz': 'South',
  '@djschreach561': 'South', 'joe nichols': 'South', 'waka flocka flame': 'South',
  // Midwest
  '42 dugg': 'Midwest', 'kanye west': 'Midwest', '20 fingers': 'Midwest',
  'aaron smith': 'Midwest', 'ann marie': 'Midwest', '98 degrees': 'Midwest'
};
const AREA_KEYS_BY_LENGTH = Object.keys(AREA_MAP).sort((a, b) => b.length - a.length);
function areaFor(artist) {
  const full = (artist || '').toLowerCase().trim();
  if (!full) return '';
  if (AREA_MAP[full]) return AREA_MAP[full];
  let lead = full.replace(/^\(.*?\)\s*/, '').replace(/^\d+\.?\s+(?=[a-z])/, '');
  lead = lead.split(/\s+(?:ft\.?|feat\.?|featuring)\s+/)[0]
             .split(/\s+x\s+/)[0].split(/\s+vs\s+/)[0].split(',')[0].trim();
  if (AREA_MAP[lead]) return AREA_MAP[lead];
  for (const k of AREA_KEYS_BY_LENGTH) {
    if (k.length >= 4 && (lead.includes(k) || full.includes(k))) return AREA_MAP[k];
  }
  return '';
}
const TRACK_AREA_OVERRIDES = {
  '1DsIYi9n24AAybnMH05VTPiFwK8vyn1uW': 'East Coast' // Cobra Starship (NYC), artist field is a track number
};

function regionFor(artist, genre, subgenre) {
  const a = (artist || '').toLowerCase().trim();
  if (a && REGION_MAP[a]) return REGION_MAP[a];
  for (const k of Object.keys(REGION_MAP)) {
    if (k && a.includes(k)) return REGION_MAP[k];
  }
  if (subgenre === 'Amapiano' || genre === 'Amapiano' || genre === 'Afrobeats') return 'Africa';
  const g = (genre || '').trim().toLowerCase();
  if (['hip-hop', 'r&b', 'top 40', 'pop', 'rock', 'country', 'latin', 'dance', 'electronic',
       'soul', 'jersey club', 'baltimore club', 'house', 'trance', 'breakbeat', 'dj edits',
       'acapella', 'soca', 'urban'].includes(g)) {
    return 'North America';
  }
  // Jason, Dec 25: no Unassigned — everything gets placed. The library is
  // US-centric, so anything still unknown lands in North America.
  return 'North America';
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

/* Editor / remixer credit from the filename — Jason, Dec 25: version rows
   should say WHOSE edit/remix it is, with their Instagram @ linked when
   we have it. "(JoeyKrash Edit)" → JoeyKrash · Edit;
   "(Clean-Cyberkid Intro_Outro)" → Cyberkid · Intro;
   "- Party Pupils Remix" → Party Pupils · Remix. */
/* Verified Instagram handles (researched + evidence-checked Dec 25, 2026;
   unverified names stay unlinked — never guess a handle). Keys are the
   lowercase editor names the parser produces. */
const EDITOR_IG = {
  sms: 'itsdjsms', // Jason's example, Dec 25, 2026
  jc: 'jasoncraig___', 'jc slam': 'jasoncraig___', // Jason's actual IG (the @djjasoncraig handle does not resolve)
  lvl10: 'jasoncraig___', // LVL10 is Jason himself (he confirmed Dec 25, 2026)
  'dj jason craig': 'jasoncraig___', // canonical editor name for all of Jason's aliases (Dec 27, 2026)
  '4b': 'dj4b', aazar: 'aazar', alectric: 'alectricofficial', audio1: 'djaudio1',
  berge: 'itsberge', bjs: 'thebeatjunkies', 'bpm supreme': 'bpmsupreme',
  bpmlatino: 'bpmlatino', brllnt: 'brillyondabeat',
  'beat junkie sound': 'thebeatjunkies', 'beat junkie sound og': 'thebeatjunkies',
  bvrnout: 'bvrnoutofficial', ck: 'clubkillers', camtrao: 'camtrao',
  'cassius g': 'cassiusg216', chief: 'chiefinspectorlelke', cream: 'djcreamnyc',
  cyberkid: 'cyberkidmusic', 'dj caujoon & dj yass': 'djcaujoon',
  'dj cova & steel': 'tweakmusictips', 'dj noise': 'djnoiseparis', 'dj od': 'djod_',
  'dj precise': 'djprecise', 'dj precise hype': 'djprecise', 'dj steaw': 'djsteaw',
  dainjazone: 'djdainjazone', 'dan solo': 'medicendan', 'david puentez': 'davidpuentez',
  dunisco: 'duniscomusic', 'emperor searcy': 'emperorsearcy', 'freak on': 'freakonmusic',
  fabian: 'djfabianlv', 'fabian physical': 'djfabianlv', freejak: 'djfreejak',
  fresco: 'frescofresh', hmc: 'headlinermusicclub', hntr: 'hntrnet',
  'illyus & barrientos': 'illyusandbarrientos', jonasu: 'jonasuofficial',
  kaytranada: 'kaytranada', kaytra: 'kaytranada', kodat: 'kodatmusic',
  lexedit: 'lexeditofficial', 'lexedit 4bar': 'lexeditofficial', moti: 'motiofficial',
  'miles medina': 'milesmedina', 'muzik junkies': 'muzikjunkies', naj: 'itsnudge',
  naken: 'naken.nekan', netgate: 'netgate.burner', 'nick bike': 'djnickbike',
  'optical disco': 'opticaldisco', 'party pupils': 'partypupils',
  pickle: 'picklesounds', 'pickle club': 'picklesounds', refresh: 'djrefreshsd',
  scooters: 'djscooter', 'shawn magda & james jager': 'shawnmagda.mp3',
  sickmix: 'sickmix707', 'starting from scratch': 'startingfromscratch',
  'tame impala': 'tameimpala', 'victor menegaux': 'victormenegaux', willo: 'willo.mp3',
  'wax motif': 'waxmotif', zoofunktion: 'zoofunktion',
  rakoon: 'rakoonmusic', 'rakoon bmore bootleg': 'rakoonmusic',
  kidcutup: 'kidcutup', "kidcutup some ol' party beatz": 'kidcutup',
  'jd live': 'jdlive', 'jd live west coast': 'jdlive',
  'chris diesel': 'djchrisdiesel', 'chris diesel epic': 'djchrisdiesel',
  'rogerson & ray montreal': 'rogerson.official', 'rogerson & ray': 'rogerson.official'
};
/* Same editor, several filename spellings — one canonical name so each
   editor gets a single profile page. */
const EDITOR_ALIAS = {
  // All of Jason's own editor names credit to DJ Jason Craig
  // (Jason, Dec 27, 2026): AiyyoJason, LVL10, Overtime, JC, SoulGrvbr.
  'aiyyojason': 'DJ Jason Craig', 'aiyyo jason': 'DJ Jason Craig',
  'jc': 'DJ Jason Craig', 'jc slam': 'DJ Jason Craig',
  'lvl10': 'DJ Jason Craig', 'overtime': 'DJ Jason Craig',
  'soulgrvbr': 'DJ Jason Craig',
  'lvl10 crash': 'DJ Jason Craig', 'overtime crash': 'DJ Jason Craig',
  'beat junkie sound og': 'Beat Junkie Sound', kaytra: 'Kaytranada',
  "jc m sprung'": 'DJ Jason Craig', 'rakoon bmore bootleg': 'Rakoon',
  'jd live west coast': 'JD Live', 'chris diesel epic': 'Chris Diesel',
  'patrick zurn sex talk': 'Patrick Zurn',
  "kidcutup some ol' party beatz": 'KidCutUp', 'fabian physical': 'Fabian',
  'dj precise hype': 'DJ Precise', 'lexedit 4bar': 'LeXeDIT',
  'rogerson & ray montreal': 'Rogerson & Ray', 'pickle club': 'Pickle'
};
const CREDIT_STOP = new Set(['clean', 'dirty', 'short', 'intro', 'outro', 'extended',
  'radio', 'acapella', 'instrumental', 'original', 'unwrapped', 'personal', 'the', 'a', 'an',
  'birthday', 'bday', 'superbowl', 'amapiano', 'dvncefloor']);
const CREDIT_REJECT = new Set(['hh', 'rave']); // HH = HeavyHits pool tag, not an editor
function cleanCreditName(raw) {
  let n = (raw || '').replace(/'[^']*'/g, ' ').replace(/["“”]/g, ' ');
  n = n.replace(/\b\d{4}\b/, ' ').replace(/[_\s]+/g, ' ').trim();
  // "Get Ready- Freejak" → the editor follows the hyphen
  if (n.includes('-')) {
    const seg = n.split('-').map(x => x.trim()).filter(Boolean);
    if (seg.length > 1 && seg[0].includes(' ') && seg[seg.length - 1].split(' ').length <= 2) {
      n = seg[seg.length - 1];
    }
  }
  const low = n.toLowerCase();
  for (const kw of [' remix ', ' edit ', ' rmx ']) {
    const i = low.lastIndexOf(kw);
    if (i > 0) { n = n.slice(i + kw.length); break; }
  }
  const parts = n.split(' ');
  while (parts.length && CREDIT_STOP.has(parts[parts.length - 1].toLowerCase())) parts.pop();
  if (parts.length > 1 && parts[parts.length - 1].toLowerCase() === 'in' &&
      parts[parts.length - 2].toLowerCase() === 'og') parts.pop(); // "OG In" = OG intro
  while (parts.length && CREDIT_STOP.has(parts[0].toLowerCase())) parts.shift();
  n = parts.join(' ').trim();
  if (!n || CREDIT_STOP.has(n.toLowerCase()) || CREDIT_REJECT.has(n.toLowerCase()) || !/[a-z0-9]/i.test(n)) return '';
  if (/^[a-z]{2,4}$/i.test(n)) n = n.toUpperCase(); // MMP, HMC, CRG…
  return n;
}
function creditFromText(s) {
  const m = /([A-Za-z0-9][A-Za-z0-9 .&'@#-]*?)\s+(edit|remix|rmx|bootleg|flip|mashup|rework|refix|intro|outro)\s*$/i.exec((s || '').trim());
  if (!m) return null;
  const name = cleanCreditName(m[1]);
  if (!name) return null;
  let kind = m[2].toLowerCase();
  kind = kind === 'rmx' ? 'Remix'
    : (kind === 'intro' || kind === 'outro') ? 'Intro'
    : kind[0].toUpperCase() + kind.slice(1);
  if (kind !== 'Intro' && /\b(intro|outro)\s*$/i.test(m[1])) kind = `Intro ${kind}`;
  return { name, kind };
}
/* Jason's own editor aliases — a credit starting with one of these
 * (the alias plus a space, for fragment credits like "AiyyoJason
 * Hey Mr. DJ") is his, credited to DJ Jason Craig. */
const JASON_EDITOR_ALIASES = ['aiyyojason', 'aiyyo jason', 'soulgrvbr', 'lvl10', 'overtime', 'jc slam', 'jc'];
function canonicalEditorCredit(name) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  let canonical = EDITOR_ALIAS[lower] || null;
  if (!canonical) {
    for (const a of JASON_EDITOR_ALIASES) {
      if (lower === a || lower.startsWith(a + ' ')) { canonical = 'DJ Jason Craig'; break; }
    }
  }
  if (!canonical) canonical = raw;
  return { name: canonical, ig: EDITOR_IG[canonical.toLowerCase()] || '' };
}

function parseEditorCredit(name) {
  const base = (name || '').replace(/\.[^.]+$/, '');
  const candidates = [];
  for (const m of base.matchAll(/\(([^)]{2,80})\)|\[([^\]]{2,80})\]/g)) {
    const norm = (m[1] || m[2]).replace(/_/g, ' ');
    candidates.push(...norm.split('-').map(x => x.trim()).filter(Boolean), norm);
  }
  candidates.push(...base.split(' - '));
  for (const c of candidates) {
    const credit = creditFromText(c);
    if (credit) {
      const canon = canonicalEditorCredit(credit.name);
      credit.name = canon.name;
      credit.ig = canon.ig;
      return credit;
    }
  }
  return null;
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

/* Leading track numbers from album rips ("01 - ", "15. ", "1-01 ",
 * "(03)", "Track 2", "01 ") are not part of the artist or title —
 * strip them (Jason, Dec 27, 2026). Carefully avoids real names that
 * start with numbers: 2 Chainz, 50 Cent, 21 Savage, 070 Shake,
 * 98 Degrees, 3 Doors Down, 112, 702 all pass through untouched. */
/* ALL CAPS display text (Jason, Dec 28): every song field the site
 * shows — artist, title, genre, subgenre, editor, key — is stored
 * uppercased so the library, song pages and lock-screen metadata all
 * read the same. Filenames, ids and IG handles are never touched. */
function caps(s) {
  return String(s || '').toUpperCase();
}

function stripTrackNumber(s) {
  let out = String(s || '');
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(/^\d{1,2}-\d{2}\s+/, '')
      .replace(/^\(\d{1,2}\)\s*/, '')
      .replace(/^track\s+\d{1,2}\b\s*[-–—.]?\s*/i, '')
      .replace(/^\d{1,2}\s*[-–—]\s+/, '')
      .replace(/^\d{1,2}\.\s+/, '')
      .replace(/^0\d\s+/, '');
    if (next === out) break;
    out = next;
  }
  return out.trim();
}

function parseFilename(name) {
  const base = stripTrackNumber(String(name || '').replace(/\.(mp3|m4a|flac|wav)$/i, ''));
  if (base.includes(' - ')) {
    const idx = base.indexOf(' - ');
    return { artist: stripTrackNumber(base.slice(0, idx)), title: stripTrackNumber(base.slice(idx + 3)) };
  }
  return { artist: '', title: base.trim() };
}

/* ---- Artist recovery (Jason, Dec 27, 2026) ----
 * Blank-artist files get a second chance from Jason's own data only —
 * never a guess: (1) a normalized filename match against the Serato
 * index (unique matches only), (2) a leading known-artist match on the
 * filename (artists taken from the index / researched catalog, longest
 * first). Sample-pack names starting with "(" and names starting with
 * a bare number are skipped — the artist is not at the front of those. */
function normalizeNameKey(name) {
  return String(name || '')
    .replace(/\.(mp3|m4a|flac|wav|aif|aiff)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function buildMatchContext(sources) {
  const idxNorm = new Map();
  const artistSet = new Map();
  const addArtist = (a) => {
    const name = String(a || '').trim();
    if (name.length < 2) return;
    const toks = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!toks.length || toks.length > 5) return;
    const k = toks.join(' ');
    if (!artistSet.has(k)) artistSet.set(k, name);
  };
  for (const [base, t] of (sources.indexByName || new Map())) {
    const k = normalizeNameKey(base);
    if (k) idxNorm.set(k, idxNorm.has(k) ? null : t);
    addArtist(t.artist);
  }
  for (const rec of (sources.catalogApproved || new Map()).values()) addArtist(rec.artist);
  for (const rec of (sources.batch2 || new Map()).values()) addArtist(rec.artist);
  const matchers = [...artistSet.entries()]
    .map(([k, name]) => ({
      name,
      toks: k.split(' '),
      re: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s_]+') + '[\\s_]*[-–—]?[\\s_]*', 'i')
    }))
    .sort((a, b) => b.toks.length - a.toks.length || b.name.length - a.name.length);
  return { idxNorm, matchers };
}

function matchByNorm(name, ctx) {
  if (!ctx) return null;
  return ctx.idxNorm.get(normalizeNameKey(name)) || null;
}

function prefixArtist(name, ctx) {
  if (!ctx || !ctx.matchers.length) return null;
  const base = stripTrackNumber(String(name || '').replace(/\.(mp3|m4a|flac|wav|aif|aiff)$/i, ''));
  if (!base || base.startsWith('(')) return null;
  const firstTok = (base.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)[0]) || '';
  if (/^\d+$/.test(firstTok)) return null;
  for (const m of ctx.matchers) {
    // Multi-token names only: a single-word match is too often the
    // first word of the song title ("Still Not a Player", "Big Ole
    // Freak") — a wrong artist is worse than a blank one.
    if (m.toks.length < 2) continue;
    const hit = base.match(m.re);
    if (!hit) continue;
    const rest = base.slice(hit[0].length).replace(/_+/g, ' ').trim();
    if (rest.length < 2) continue;
    // If all that remains is version tags in parentheses, the match
    // ate the actual title — reject it.
    if (rest.replace(/\([^)]*\)|\[[^\]]*\]/g, '').trim().length < 2) continue;
    return { artist: m.name, rest };
  }
  return null;
}

/* Jason's screening rules. Returns a reason string, or null if approved. */
function screenReason(rec) {
  const blob = `${rec.artist} ${rec.title} ${rec.name}`.toLowerCase();
  const genre = (rec.genre || '').trim().toLowerCase();
  if (blob.includes('utep')) return 'UTEP';
  if (['sound fx', 'sound effects', 'fx', 'dj drops', 'drops'].includes(genre)) return 'Sound FX genre';
  if (rec.duration_sec && rec.duration_sec < 60) return 'Under 60 seconds (drops/FX screen)';
  if (rec.duration_sec && rec.duration_sec > 900) return 'Over 15 minutes';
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
  const matchCtx = buildMatchContext(sources);
  const tracks = [];
  const excluded = [];

  for (const f of driveFiles) {
    if (!f.mimeType || !f.mimeType.startsWith('audio/')) continue;
    const name = f.name;
    const cat = catalogApproved.get(f.id);
    const b2 = batch2.get(f.id);
    const idx = indexByName.get(name) || matchByNorm(name, matchCtx);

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
    artist = stripTrackNumber(artist);
    title = stripTrackNumber(title);
    if (!artist) {
      const p = prefixArtist(name, matchCtx);
      if (p) {
        artist = p.artist;
        const baseOnly = stripTrackNumber(name.replace(/\.(mp3|m4a|flac|wav|aif|aiff)$/i, ''));
        if (!title || title === baseOnly) title = p.rest;
      }
    }
    if (!subgenre) subgenre = subgenreFor(idx, name);
    if (!region || region === 'Unassigned') {
      region = regionFor(artist, genre, subgenre);
    }
    const regionOverride = TRACK_REGION_OVERRIDES[f.id];
    if (regionOverride) region = regionOverride;
    let area = '';
    if (region === 'North America') {
      area = TRACK_AREA_OVERRIDES[f.id] || areaFor(artist) ||
        (subgenre === 'West Coast' ? 'West Coast' : '');
    }

    // ALL CAPS display text across the whole site (Jason, Dec 28).
    artist = caps(artist);
    title = caps(title);
    genre = caps(genre);
    subgenre = caps(subgenre);
    const credit = parseEditorCredit(name);
    const rec = {
      id: f.id,
      name,
      artist,
      title,
      genre,
      subgenre,
      editor: credit ? caps(credit.name) : '',
      editor_kind: credit ? credit.kind : '',
      editor_ig: credit ? credit.ig : '',
      bpm: normalizeBpm(bpm),
      key: caps(key || ''),
      year: year || '',
      duration_sec: duration,
      clean_dirty: cleanDirty(name),
      version: versionType(name),
      size_mb: f.size ? Math.round((parseInt(f.size, 10) / 1048576) * 10) / 10 : null,
      drive_id: f.id,
      drive_link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
      region,
      area,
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

module.exports = { buildCatalog, screenReason, stripTrackNumber, caps, canonicalEditorCredit, normalizeNameKey, buildMatchContext, matchByNorm, prefixArtist, regionFor, areaFor, AREAS, parseFilename, parseEditorCredit, EDITOR_IG, directDownloadUrl, durToSec, normalizeBpm, TRACK_REGION_OVERRIDES };
