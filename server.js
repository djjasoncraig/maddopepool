'use strict';
/*
 * MAD DOPE RECORD POOL — standalone server.
 * Express + JSON-file store. Member accounts with case-sensitive
 * email/username sign-in, member MP3 uploads, Drive-backed catalog.
 */
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { execFile } = require('child_process');

/* ---------- secret-file env loader (Render Secret Files) ----------
 * Render mounts secret files at /etc/secrets/<name>. If a `.env` secret
 * file exists, load its KEY=VALUE lines into process.env WITHOUT
 * overwriting variables already set. This is a fallback path for the
 * Google OAuth credentials in case dashboard env vars don't reach the
 * process. Runs before any lib module reads process.env. */
(function loadSecretEnv() {
  const candidates = [
    process.env.SECRET_ENV_PATH,
    '/etc/secrets/.env',
    path.join(__dirname, '.env')
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        const key = m[1];
        let val = m[2];
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
        if (val && process.env[key] === undefined) process.env[key] = val;
      }
      console.log('Loaded secret env file:', file);
    } catch (_) { /* not present — fine */ }
  }
})();

const store = require('./lib/store');
const storage = require('./lib/storage');
const auth = require('./lib/auth');
const { buildCatalog, screenReason, stripTrackNumber, caps, canonicalEditorCredit, buildMatchContext, matchByNorm, prefixArtist, parseFilename, directDownloadUrl, normalizeBpm, regionFor, areaFor, durToSec } = require('./lib/catalog-core');
const { loadSources } = require('./lib/sources');
const { scanDriveFolder } = require('./lib/drive-scan');

const PORT = process.env.PORT || 4173;

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

/* ---------- session cookie (tiny inline parser) ---------- */
function sessionToken(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === 'mdrp_session') return decodeURIComponent(v.join('='));
  }
  return null;
}
function setSessionCookie(res, token) {
  // 10 years — once a member signs up on a device, they stay signed in.
  res.setHeader('Set-Cookie',
    `mdrp_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${10 * 365 * 24 * 3600}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'mdrp_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
}
app.use((req, res, next) => {
  req.sessionToken = sessionToken(req);
  req.user = auth.userForSession(req.sessionToken);
  next();
});
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required.' });
  next();
}

/* ---------- catalog store ---------- */
function getCatalog() {
  return store.load('tracks.json', { tracks: [], meta: { lastUpdated: null } });
}
function saveCatalog(tracks, meta) { store.save('tracks.json', { tracks, meta }); }

/* ---------- API: catalog ---------- */
app.get('/api/tracks', (req, res) => {
  if (Date.now() - lastSyncAt > 10 * 60 * 1000) autoSync('stale-read');
  const { tracks, meta } = getCatalog();
  res.json({ tracks, meta, user: req.user ? auth.publicUser(req.user) : null });
});

/*
 * Drive audio proxy. Drive's usercontent host answers with
 * `Cross-Origin-Resource-Policy: same-site` (plus a CSP sandbox), so a
 * browser refuses to play the audio when the player 302-redirects there
 * from this site's origin — every track failed with "Could not stream".
 * Fetching the file server-side and piping it through our own origin
 * fixes playback. The client's Range header is forwarded and Drive's
 * 206 / Content-Range / Content-Length / Content-Type are passed back,
 * so seeking and the visitor 30-second mid-song preview keep working.
 */
async function proxyDrive(req, res, track, asDownload) {
  const headers = {};
  if (req.headers.range) headers.Range = req.headers.range;
  let up;
  try {
    up = await fetch(directDownloadUrl(track.drive_id), { headers, redirect: 'follow' });
  } catch (e) {
    if (!res.headersSent) res.status(502).json({ error: 'Could not reach Drive for that track.' });
    return;
  }
  if (!up.ok && up.status !== 206) {
    try { if (up.body) await up.body.cancel(); } catch (e) { /* already closed */ }
    if (!res.headersSent) res.status(502).json({ error: 'Drive refused that track.' });
    return;
  }
  res.status(up.status);
  for (const h of ['content-type', 'content-length', 'content-range']) {
    const v = up.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  res.setHeader('Accept-Ranges', up.headers.get('accept-ranges') || 'bytes');
  if (asDownload) {
    const name = String(track.name || 'track.mp3').replace(/["\r\n]/g, '');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  }
  if (!up.body) { res.end(); return; }
  const body = Readable.fromWeb(up.body);
  req.on('close', () => body.destroy());
  body.on('error', () => { if (!res.headersSent) res.status(502); res.end(); });
  body.pipe(res);
}

/* Stream/download a member upload that lives in Drive: fetched with the
 * service account's credentials and piped through this origin. */
async function proxyDriveUpload(req, res, fileId, download, filename) {
  let up;
  try {
    up = await storage.driveFetch(fileId, req.headers.range);
  } catch (e) { return res.status(502).json({ error: 'Could not fetch that upload from Drive.' }); }
  res.status(up.status);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges'])
    if (up.headers.get(h)) res.set(h, up.headers.get(h));
  res.set('Accept-Ranges', 'bytes');
  if (download) res.set('Content-Disposition', `attachment; filename="${String(filename || 'track.mp3').replace(/"/g, '')}"`);
  if (!up.body) { res.end(); return; }
  const body = Readable.fromWeb(up.body);
  req.on('close', () => body.destroy());
  body.on('error', () => { if (!res.headersSent) res.status(502); res.end(); });
  body.pipe(res);
}

app.get('/api/stream/:id', async (req, res) => {
  const { tracks } = getCatalog();
  const t = tracks.find(x => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Track not found.' });
  if (t.source === 'upload') {
    if (storage.isDrive(t.file)) return proxyDriveUpload(req, res, t.file.slice(6), false);
    return res.redirect(`/media/${encodeURIComponent(t.file)}`);
  }
  return proxyDrive(req, res, t, false);
});

app.get('/api/download/:id', async (req, res) => {
  const { tracks } = getCatalog();
  const t = tracks.find(x => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Track not found.' });
  if (t.source === 'upload') {
    if (storage.isDrive(t.file)) return proxyDriveUpload(req, res, t.file.slice(6), true, t.name);
    return res.redirect(`/media/${encodeURIComponent(t.file)}`);
  }
  return proxyDrive(req, res, t, true);
});

/* ---------- one-time Drive connection (owner) ----------
 * Jason signs in on the site, opens /api/drive/connect, consents on
 * Google, and the callback shows him the refresh token ONCE so he can
 * paste it into Render as GOOGLE_REFRESH_TOKEN. The token is never
 * stored on the server (the free-tier disk wipes anyway). Both routes
 * require a signed-in member session. */
const PUBLIC_URL = process.env.MDRP_PUBLIC_URL || 'https://mad-dope-record-pool.onrender.com';

app.get('/api/drive/connect', requireAuth, (req, res) => {
  const id = process.env.GOOGLE_CLIENT_ID;
  if (!id) return res.status(400).send('GOOGLE_CLIENT_ID is not set on the server yet — add the OAuth credentials in Render first.');
  const params = new URLSearchParams({
    client_id: id,
    redirect_uri: `${PUBLIC_URL}/api/drive/callback`,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/drive',
    access_type: 'offline',
    prompt: 'consent',
    login_hint: 'iamjasoncraig@gmail.com'
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

app.get('/api/drive/callback', requireAuth, async (req, res) => {
  const code = req.query.code;
  if (!code) return res.status(400).send('Google did not return a code.');
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${PUBLIC_URL}/api/drive/callback`,
        grant_type: 'authorization_code'
      })
    });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) {
      return res.status(400).send('Google did not issue a refresh token. Remove "Mad Dope Record Pool" under Google Account → Security → Third-party access, then open /api/drive/connect again.');
    }
    res.set('Content-Type', 'text/html');
    res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;background:#111;color:#eee;padding:24px">
      <h2>Drive connected — one last paste</h2>
      <p>Copy this refresh token and paste it in Render → your service → Environment as <b>GOOGLE_REFRESH_TOKEN</b>, then save (the site restarts itself). This page is the only place the token is shown.</p>
      <textarea readonly style="width:100%;height:90px" onclick="this.select()">${j.refresh_token}</textarea>
      <p>After the restart, uploads from the site land in the MAD DOPE RECORD POOL Drive folder.</p>
      </body></html>`);
  } catch (e) {
    res.status(502).send('Token exchange failed — try /api/drive/connect again.');
  }
});

let syncing = false;
async function runSync() {
  const files = await scanDriveFolder();
  const { tracks: current } = getCatalog();
  const uploads = current.filter(t => t.source === 'upload');
  /* Merge, never blind-replace: tracks already in the catalog keep the
   * rich metadata they were seeded with (the server's own source files
   * are empty, so a from-scratch rebuild would strip durations, keys and
   * tagged genres). Only genuinely new Drive files are cataloged fresh;
   * files deleted from Drive drop out. */
  const existing = new Map(
    current.filter(t => t.source !== 'upload').map(t => [t.drive_id || t.id, t])
  );
  const scannedIds = new Set(files.map(f => f.id));
  const newFiles = files.filter(f => !existing.has(f.id));
  const sources = loadSources();
  const { tracks: fresh, excluded } = buildCatalog(newFiles, sources);
  const matchCtx = buildMatchContext(sources);
  const kept = [...existing.values()]
    .filter(t => scannedIds.has(t.drive_id || t.id))
    .filter(t => !(t.duration_sec > 900))
    .map(t => {
      const artist = stripTrackNumber(t.artist || '');
      const title = stripTrackNumber(t.title || '');
      let out = (artist !== t.artist || title !== t.title) ? { ...t, artist, title } : t;
      // Editor aliases: Jason's own names (JC, LVL10, Overtime,
      // AiyyoJason, SoulGrvbr) all credit to DJ Jason Craig.
      if (out.editor) {
        const canon = canonicalEditorCredit(out.editor);
        if (canon && (canon.name !== out.editor || canon.ig !== (out.editor_ig || ''))) {
          out = { ...out, editor: canon.name, editor_ig: canon.ig };
        }
      }
      // Artist recovery for blank-artist entries, from Jason's own
      // Serato index / known artists only — never a guess. (Inert on
      // the hosted server, whose source files are empty; the recovered
      // values ride in the baked catalog and are preserved here.)
      if (!out.artist) {
        const idx = matchByNorm(out.name, matchCtx);
        if (idx && (idx.artist || '').trim()) {
          out = { ...out,
            artist: idx.artist.trim(),
            title: out.title || (idx.title || '').trim(),
            bpm: out.bpm || idx.bpm || '',
            key: out.key || idx.key || '',
            genre: out.genre || idx.genre || '',
            duration_sec: out.duration_sec || durToSec(idx.dur) || 0 };
        } else {
          const p = prefixArtist(out.name, matchCtx);
          if (p) {
            const baseOnly = stripTrackNumber(String(out.name || '').replace(/\.(mp3|m4a|flac|wav|aif|aiff)$/i, ''));
            out = { ...out, artist: p.artist, title: (!out.title || out.title === baseOnly) ? p.rest : out.title };
          }
        }
      }
      // ALL CAPS display fields (Jason, Dec 28) — applied last so
      // recovered artists land capped too, and every sync keeps the
      // whole catalog uniform.
      out = { ...out,
        artist: caps(out.artist || ''),
        title: caps(out.title || ''),
        genre: caps(out.genre || ''),
        subgenre: caps(out.subgenre || ''),
        editor: caps(out.editor || ''),
        key: caps(out.key || '') };
      return out;
    });
  const meta = {
    lastUpdated: new Date().toISOString(),
    driveCount: kept.length + fresh.length,
    uploadCount: uploads.length,
    screenedOut: excluded.length,
    added: fresh.length
  };
  saveCatalog([...kept, ...fresh, ...uploads], meta);
  return meta;
}
app.post('/api/sync', async (req, res) => {
  if (syncing) return res.status(409).json({ error: 'A sync is already running.' });
  syncing = true;
  try {
    const meta = await runSync();
    res.json({ ok: true, meta });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    syncing = false;
  }
});

/* Automatic library sync — there is no Sync button by design. The
 * catalog refreshes itself from Drive: once shortly after startup,
 * every 15 minutes while the server is awake, and in the background
 * whenever the catalog is served stale. New music in Drive simply
 * shows up on the next refresh. */
let lastSyncAt = 0;
async function autoSync(reason) {
  if (syncing) return;
  if (Date.now() - lastSyncAt < 5 * 60 * 1000) return;
  syncing = true;
  try {
    const meta = await runSync();
    lastSyncAt = Date.now();
    console.log('Auto-sync (' + reason + '):', JSON.stringify(meta));
  } catch (e) {
    console.error('Auto-sync (' + reason + ') failed:', e.message);
  } finally {
    syncing = false;
  }
}
setTimeout(() => autoSync('startup'), 5000);
setInterval(() => autoSync('interval'), 15 * 60 * 1000);

app.get('/healthz', (req, res) => res.json({ ok: true }));

/* ---------- API: accounts ---------- */
app.get('/api/me', (req, res) => {
  if (!req.user) return res.json({ user: null });
  const { tracks } = getCatalog();
  const mine = tracks.filter(t => t.source === 'upload' && t.owner_id === req.user.id);
  res.json({ user: auth.publicUser(req.user), uploads: mine });
});

app.post('/api/signup', (req, res) => {
  const { email, password, username } = req.body || {};
  if (!email || !email.includes('@')) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!password || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const { user, error } = auth.createUser({ email, password, username });
  if (error) return res.status(400).json({ error });
  const token = auth.createSession(user);
  setSessionCookie(res, token);
  res.json({ user: auth.publicUser(user) });
});

app.post('/api/signin', (req, res) => {
  const { identifier, password } = req.body || {};
  if (!identifier || !password) return res.status(400).json({ error: 'Enter your email or DJ name and your password.' });
  const user = auth.findByIdentifier(identifier); // identifier match ignores case; password does not
  if (!user) {
    return res.status(401).json({ error: 'No account with that email or DJ name — check the spelling, or sign up.', code: 'NO_ACCOUNT' });
  }
  if (!user.pass) {
    // Restored account (store wiped by a redeploy): the password they type
    // now becomes the account password and signs them in.
    auth.setPassword(user.id, password);
  } else if (!auth.verifyPassword(password, user.pass)) {
    return res.status(401).json({ error: 'That password doesn\'t match — passwords are case sensitive.' });
  }
  const token = auth.createSession(user);
  setSessionCookie(res, token);
  res.json({ user: auth.publicUser(user) });
});

app.post('/api/signout', (req, res) => {
  auth.destroySession(req.sessionToken);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.patch('/api/me', requireAuth, (req, res) => {
  const { username } = req.body || {};
  const { user, error } = auth.updateUser(req.user.id, { username });
  if (error) return res.status(400).json({ error });
  res.json({ user: auth.publicUser(user) });
});

/* ---------- API: member uploads ---------- */
const upload = multer({
  storage: multer.diskStorage({
    destination: require('os').tmpdir(),
    filename: (req, file, cb) => cb(null, `mdrp-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.tmp`)
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/\.mp3$/i.test(file.originalname) || file.mimetype === 'audio/mpeg') cb(null, true);
    else cb(new Error('MP3 files only.'));
  }
});

function probeMp3(filePath) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', filePath],
      { timeout: 20000 }, (err, stdout) => {
        if (err) return resolve({});
        try {
          const fmt = (JSON.parse(stdout).format) || {};
          const tags = fmt.tags || {};
          resolve({
            duration: fmt.duration ? Math.round(parseFloat(fmt.duration)) : 0,
            artist: tags.artist || tags.ARTIST || '',
            title: tags.title || tags.TITLE || '',
            genre: tags.genre || tags.GENRE || ''
          });
        } catch (e) { resolve({}); }
      });
  });
}

app.post('/api/upload', requireAuth, upload.single('file'), async (req, res) => {
  try {
  if (!req.file) return res.status(400).json({ error: 'No MP3 file received.' });
  const meta = await probeMp3(req.file.path);
  const parsed = parseFilename(req.file.originalname);
  const rec = {
    id: 'up-' + crypto.randomUUID(),
    name: req.file.originalname,
    file: '',
    artist: caps((req.body.artist || meta.artist || parsed.artist || '').trim()),
    title: caps((req.body.title || meta.title || parsed.title || '').trim()),
    genre: caps((req.body.genre || meta.genre || '').trim()),
    subgenre: caps((req.body.subgenre || '').trim()),
    bpm: normalizeBpm((req.body.bpm || '').trim()),
    key: caps((req.body.key || '').trim()),
    year: (req.body.year || '').trim(),
    duration_sec: meta.duration || 0,
    clean_dirty: '',
    version: 'Original',
    size_mb: Math.round((req.file.size / 1048576) * 10) / 10,
    drive_id: '',
    drive_link: '',
    region: (req.body.region || '').trim() ||
      regionFor((req.body.artist || meta.artist || parsed.artist || '').trim(),
                (req.body.genre || meta.genre || '').trim(), (req.body.subgenre || '').trim()),
    area: '',
    created_time: new Date().toISOString(),
    source: 'upload',
    owner_id: req.user.id,
    uploaded_by: req.user.username || req.user.email
  };
  if (rec.region === 'North America') rec.area = areaFor(rec.artist);
  const reason = screenReason(rec);
  if (reason) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: `That file can't go in the pool: ${reason}.` });
  }
  rec.file = await storage.save(req.file.path, req.file.originalname);
  const { tracks, meta: catMeta } = getCatalog();
  tracks.push(rec);
  catMeta.lastUpdated = new Date().toISOString();
  catMeta.uploadCount = tracks.filter(t => t.source === 'upload').length;
  saveCatalog(tracks, catMeta);
  res.json({ track: rec });
  } catch (e) {
    if (req.file) fs.unlink(req.file.path, () => {});
    res.status(500).json({ error: e.message || 'Upload failed.' });
  }
});

function ownUpload(req, res) {
  const { tracks, meta } = getCatalog();
  const t = tracks.find(x => x.id === req.params.id && x.source === 'upload');
  if (!t) { res.status(404).json({ error: 'Upload not found.' }); return null; }
  if (t.owner_id !== req.user.id) { res.status(403).json({ error: 'That upload belongs to another member.' }); return null; }
  return { tracks, meta, track: t };
}

app.patch('/api/uploads/:id', requireAuth, (req, res) => {
  const found = ownUpload(req, res);
  if (!found) return;
  const { tracks, meta, track } = found;
  for (const f of ['title', 'artist', 'genre', 'subgenre', 'region', 'bpm', 'key', 'year']) {
    if (req.body[f] !== undefined) {
      track[f] = f === 'bpm' ? normalizeBpm(String(req.body[f]).trim()) : String(req.body[f]).trim();
    }
  }
  const reason = screenReason(track);
  if (reason) return res.status(400).json({ error: `Those details can't go in the pool: ${reason}.` });
  meta.lastUpdated = new Date().toISOString();
  saveCatalog(tracks, meta);
  res.json({ track });
});

app.post('/api/uploads/:id/replace', requireAuth, upload.single('file'), async (req, res) => {
  try {
  const found = ownUpload(req, res);
  if (!found) { if (req.file) fs.unlink(req.file.path, () => {}); return; }
  if (!req.file) return res.status(400).json({ error: 'No MP3 file received.' });
  const { tracks, meta, track } = found;
  const probed = await probeMp3(req.file.path);
  const oldFile = track.file;
  if (probed.duration) track.duration_sec = probed.duration;
  track.size_mb = Math.round((req.file.size / 1048576) * 10) / 10;
  const reason = screenReason(track);
  if (reason) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: `That file can't go in the pool: ${reason}.` });
  }
  track.file = await storage.save(req.file.path, req.file.originalname);
  track.name = req.file.originalname;
  track.created_time = new Date().toISOString();
  storage.remove(oldFile);
  meta.lastUpdated = new Date().toISOString();
  saveCatalog(tracks, meta);
  res.json({ track });
  } catch (e) {
    if (req.file) fs.unlink(req.file.path, () => {});
    if (!res.headersSent) res.status(500).json({ error: e.message || 'Replace failed.' });
  }
});

app.delete('/api/uploads/:id', requireAuth, (req, res) => {
  const found = ownUpload(req, res);
  if (!found) return;
  const { tracks, meta, track } = found;
  storage.remove(track.file);
  const rest = tracks.filter(t => t.id !== track.id);
  meta.lastUpdated = new Date().toISOString();
  meta.uploadCount = rest.filter(t => t.source === 'upload').length;
  saveCatalog(rest, meta);
  res.json({ ok: true });
});

/* ---------- static ---------- */
app.use('/media', express.static(storage.localDir(), { acceptRanges: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  if (err) return res.status(400).json({ error: err.message || 'Something went wrong.' });
  next();
});

app.listen(PORT, () => {
  const { tracks, meta } = getCatalog();
  console.log(`MAD DOPE RECORD POOL running at http://localhost:${PORT}`);
  console.log(`Catalog: ${tracks.length} tracks (last updated ${meta.lastUpdated || 'never — run npm run seed'})`);
  // Free-tier self-heal: hosts with ephemeral disks boot with an empty
  // store. The Drive folder is the source of truth, so rebuild in the
  // background instead of serving an empty pool.
  if (tracks.length === 0 && !syncing) {
    syncing = true;
    console.log('Empty catalog on boot — rebuilding from Drive in the background…');
    runSync()
      .then(m => console.log(`Boot sync done: ${m.driveCount} tracks.`))
      .catch(e => console.error('Boot sync failed:', e.message))
      .finally(() => { syncing = false; });
  }
});
