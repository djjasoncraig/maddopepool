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
const { execFile } = require('child_process');

const store = require('./lib/store');
const storage = require('./lib/storage');
const auth = require('./lib/auth');
const { buildCatalog, screenReason, parseFilename, directDownloadUrl } = require('./lib/catalog-core');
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
  res.setHeader('Set-Cookie',
    `mdrp_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${30 * 24 * 3600}`);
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
  const { tracks, meta } = getCatalog();
  res.json({ tracks, meta, user: req.user ? auth.publicUser(req.user) : null });
});

app.get('/api/stream/:id', (req, res) => {
  const { tracks } = getCatalog();
  const t = tracks.find(x => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Track not found.' });
  if (t.source === 'upload') return res.redirect(`/media/${encodeURIComponent(t.file)}`);
  return res.redirect(directDownloadUrl(t.drive_id));
});

let syncing = false;
async function runSync() {
  const files = await scanDriveFolder();
  const { tracks: driveTracks, excluded } = buildCatalog(files, loadSources());
  const { tracks: current } = getCatalog();
  const uploads = current.filter(t => t.source === 'upload');
  const meta = {
    lastUpdated: new Date().toISOString(),
    driveCount: driveTracks.length,
    uploadCount: uploads.length,
    screenedOut: excluded.length
  };
  saveCatalog([...driveTracks, ...uploads], meta);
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
  const token = auth.createSession(user.id);
  setSessionCookie(res, token);
  res.json({ user: auth.publicUser(user) });
});

app.post('/api/signin', (req, res) => {
  const { identifier, password } = req.body || {};
  if (!identifier || !password) return res.status(400).json({ error: 'Enter your email or DJ name and your password.' });
  const user = auth.findByIdentifier(identifier); // case sensitive, exact match
  if (!user || !auth.verifyPassword(password, user.pass)) {
    return res.status(401).json({ error: 'No match. Sign-in is case sensitive — check the exact email/DJ name and password.' });
  }
  const token = auth.createSession(user.id);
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
    artist: (req.body.artist || meta.artist || parsed.artist || '').trim(),
    title: (req.body.title || meta.title || parsed.title || '').trim(),
    genre: (req.body.genre || meta.genre || '').trim(),
    subgenre: (req.body.subgenre || '').trim(),
    bpm: (req.body.bpm || '').trim(),
    key: (req.body.key || '').trim(),
    year: (req.body.year || '').trim(),
    duration_sec: meta.duration || 0,
    clean_dirty: '',
    version: 'Original',
    size_mb: Math.round((req.file.size / 1048576) * 10) / 10,
    drive_id: '',
    drive_link: '',
    region: (req.body.region || '').trim() || 'Unassigned',
    created_time: new Date().toISOString(),
    source: 'upload',
    owner_id: req.user.id,
    uploaded_by: req.user.username || req.user.email
  };
  const reason = screenReason(rec);
  if (reason) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: `That file can't go in the pool: ${reason}.` });
  }
  rec.file = storage.save(req.file.path, req.file.originalname);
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
    if (req.body[f] !== undefined) track[f] = String(req.body[f]).trim();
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
  track.file = storage.save(req.file.path, req.file.originalname);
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
