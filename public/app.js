'use strict';
/* MAD DOPE RECORD POOL — client */
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => [...(el || document).querySelectorAll(s)];

let TRACKS = [];
let META = {};
let USER = null;
let VIEW = { type: 'all', value: '' };
let QUERY = '';

const audio = $('#audio');

/* ---------------- helpers ---------------- */
function fmtTime(s) {
  if (!s || isNaN(s)) return '--:--';
  s = Math.round(s);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
let toastTimer = null;
function toast(msg, ms = 3400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function streamUrl(t) {
  return t.source === 'upload' ? `/media/${encodeURIComponent(t.file)}` : `/api/stream/${t.id}`;
}
function downloadUrl(t) {
  return t.source === 'upload'
    ? `/media/${encodeURIComponent(t.file)}`
    : `/api/download/${t.id}`;
}

/* ---------------- grouping: one entry per song, versions inside ---------------- */
const VERSION_WORDS = /\b(intro|extended|remix|edit|clean|dirty|original|short|radio|instrumental|acapella|club|dub|version|vip|bootleg|rework|flip|mashup|transition|trans)\b/gi;
function coreTitle(t) {
  let s = String(t || '');
  s = s.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');
  s = s.replace(/\s+-\s+.*$/, ' ');
  s = s.replace(VERSION_WORDS, ' ');
  return s.replace(/\s+/g, ' ').trim() || String(t || '').trim();
}
const V_ORDER = { 'Original': 0, 'Intro': 1, 'Extended': 2, 'Edit': 3, 'Remix': 4, 'Short Edit': 5 };
function groupTracks(tracks) {
  const map = new Map();
  for (const t of tracks) {
    const key = `${(t.artist || '').toLowerCase()}|${coreTitle(t.title).toLowerCase()}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  const groups = [];
  for (const versions of map.values()) {
    versions.sort((a, b) =>
      (V_ORDER[a.version] ?? 9) - (V_ORDER[b.version] ?? 9) ||
      String(a.name).localeCompare(String(b.name)));
    const p = versions[0];
    groups.push({
      key: `${(p.artist || '').toLowerCase()}|${coreTitle(p.title).toLowerCase()}`,
      title: coreTitle(p.title),
      artist: p.artist,
      primary: p,
      versions,
      created: versions.reduce((m, v) => (v.created_time > m ? v.created_time : m), '')
    });
  }
  return groups;
}

/* ---------------- filtering / search ---------------- */
function haystack(t) {
  return [t.title, t.artist, t.genre, t.subgenre, t.bpm, t.key, t.clean_dirty, t.name, t.region, t.version]
    .join(' ').toLowerCase();
}
function matchesQuery(t) {
  if (!QUERY) return true;
  const h = haystack(t);
  return QUERY.toLowerCase().split(/\s+/).every(tok => h.includes(tok));
}
function viewTracks() {
  let list = TRACKS;
  if (VIEW.type === 'genre') list = list.filter(t => (t.genre || '').trim().toLowerCase() === VIEW.value);
  else if (VIEW.type === 'subgenre') list = list.filter(t => (t.subgenre || '').trim().toLowerCase() === VIEW.value);
  else if (VIEW.type === 'region') list = list.filter(t => (t.region || '') === VIEW.value);
  else if (VIEW.type === 'recent') {
    return [...list].sort((a, b) => (b.created_time || '').localeCompare(a.created_time || '')).slice(0, 50);
  }
  return list.filter(matchesQuery);
}

/* ---------------- sidebar ---------------- */
const GENRE_ORDER = ['Hip-Hop', 'Top 40', 'Dance', 'Latin', 'R&B', 'Urban', 'Timeless'];
const REGION_ORDER = ['North America', 'South America', 'Europe', 'Africa', 'Asia', 'Australia', 'Middle East', 'Unassigned'];
function titleCase(s) { return s.replace(/\w\S*/g, w => w[0].toUpperCase() + w.slice(1)); }
function distinct(field, order) {
  const map = new Map();
  for (const t of TRACKS) {
    const v = (t[field] || '').trim();
    if (!v) continue;
    const k = v.toLowerCase();
    if (!map.has(k)) map.set(k, field === 'genre' ? titleCase(v) : v);
  }
  const vals = [...map.values()];
  if (order) {
    vals.sort((a, b) => {
      const ia = order.indexOf(a), ib = order.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a.localeCompare(b);
    });
  } else vals.sort((a, b) => a.localeCompare(b));
  return vals;
}
function renderSidebar() {
  const fill = (el, values, type) => {
    el.innerHTML = values.map(v =>
      `<button class="nav-item ${VIEW.type === type && VIEW.value === (type === 'region' ? v : v.toLowerCase()) ? 'active' : ''}" data-type="${type}" data-value="${esc(v)}">${esc(v)}</button>`).join('');
  };
  fill($('#nav-genres'), distinct('genre', GENRE_ORDER), 'genre');
  fill($('#nav-subgenres'), distinct('subgenre'), 'subgenre');
  fill($('#nav-regions'), distinct('region', REGION_ORDER), 'region');
  $$('#side-nav .nav-item[data-view]').forEach(b =>
    b.classList.toggle('active', VIEW.type === b.dataset.view));
  const lu = META.lastUpdated ? new Date(META.lastUpdated) : null;
  $('#last-updated').textContent = lu ? `Last updated ${lu.toLocaleDateString()} · ${lu.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
  renderAccount();
}
function renderAccount() {
  const box = $('#account-box');
  if (USER) {
    box.innerHTML = `
      <div class="acct-name">Signed in as <b>${esc(USER.username || USER.email)}</b></div>
      <button class="gold-btn" id="acct-profile">My Profile / Uploads</button>
      <button class="ghost-btn" id="acct-signout">Sign Out</button>`;
    $('#acct-profile').onclick = () => setView('profile');
    $('#acct-signout').onclick = signOut;
  } else {
    box.innerHTML = `<button class="gold-btn" id="acct-signin">Sign In / Sign Up</button>`;
    $('#acct-signin').onclick = () => openAuth('signin');
  }
}

/* ---------------- track rendering ---------------- */
function metaLine(t) {
  const bits = [];
  if (t.bpm) bits.push(`<b>${esc(t.bpm)}</b> BPM`);
  if (t.genre) bits.push(esc(t.genre));
  if (t.key) bits.push(`Key <b>${esc(t.key)}</b>`);
  bits.push(fmtTime(t.duration_sec));
  return bits.join(' · ');
}
function versionLabel(t) {
  return [t.version, t.clean_dirty].filter(Boolean).join(' · ') || 'Original';
}
function playBtn(t, cls) {
  return `<button class="${cls}" data-play="${esc(t.id)}" aria-label="Play">▶</button>`;
}
function dlBtn(t) {
  if (!USER) return '';
  return `<a class="dl-btn" href="${esc(downloadUrl(t))}" download title="Download">⬇</a>`;
}
function trackRow(g) {
  const p = g.primary;
  const credit = p.source === 'upload' && p.uploaded_by
    ? `<div class="t-credit">Uploaded by ${esc(p.uploaded_by)}</div>` : '';
  const multi = g.versions.length > 1;
  const versionsHtml = multi ? `
    <div class="versions hidden" id="v-${CSS.escape(g.key)}">
      ${g.versions.map(v => `
        <div class="version-row">
          ${playBtn(v, 'v-play')}
          <span class="v-label">${esc(versionLabel(v))}</span>
          <span class="v-meta">${metaLine(v)}</span>
          ${dlBtn(v)}
        </div>`).join('')}
    </div>` : '';
  return `
  <div class="track" data-group="${esc(g.key)}">
    <div class="track-main lib-grid">
      ${playBtn(p, 'play-btn')}
      <div class="c-title">
        <span class="t-title">${esc(g.title)}</span>
        ${credit}
      </div>
      <div class="c-artist t-artist">${esc(g.artist || '')}</div>
      <div class="c-bpm">${esc(p.bpm || '')}</div>
      <div class="c-genre">${esc(p.genre || '')}</div>
      <div class="c-key">${esc(p.key || '')}</div>
      <div class="c-time">${fmtTime(p.duration_sec)}</div>
      <div class="c-act">${multi ? `<button class="versions-btn" data-versions="${esc(g.key)}">${g.versions.length} versions ▾</button>` : dlBtn(p)}</div>
    </div>
    ${versionsHtml}
  </div>`;
}
function chartRow(g, rank) {
  const p = g.primary;
  return `
  <div class="chart-row chart-grid" data-play="${esc(p.id)}">
    <span class="rank">${rank}</span>
    ${playBtn(p, 'play-btn')}
    <div class="c-title"><span class="t-title">${esc(g.title)}</span></div>
    <div class="c-artist t-artist">${esc(g.artist || '')}</div>
    <div class="c-bpm">${esc(p.bpm || '')}</div>
    <div class="c-genre">${esc(p.genre || '')}</div>
    <div class="c-key">${esc(p.key || '')}</div>
    <div class="c-time">${fmtTime(p.duration_sec)}</div>
  </div>`;
}

function renderMain() {
  const isProfile = VIEW.type === 'profile';
  $('#profile-view').classList.toggle('hidden', !isProfile);
  $('#track-list').classList.toggle('hidden', isProfile);
  const libHead = $('#lib-head');
  if (libHead) libHead.classList.toggle('hidden', isProfile);
  $('#chart').closest('#home-sections').classList.toggle('hidden', isProfile);
  if (isProfile) { renderProfile(); return; }

  const searching = QUERY.length > 0;
  const isHome = VIEW.type === 'all' && !searching;
  $('#home-sections').classList.toggle('hidden', !isHome);
  $('#view-title').classList.toggle('hidden', isHome);
  if (!isHome) {
    $('#view-title').textContent =
      VIEW.type === 'recent' ? 'Recently Added' :
      VIEW.type === 'genre' ? titleCase(VIEW.value) :
      VIEW.type === 'subgenre' ? VIEW.value :
      VIEW.type === 'region' ? VIEW.value :
      `Search: “${QUERY}”`;
  }
  if (isHome) {
    // genre tiles
    $('#genre-tiles').innerHTML = distinct('genre', GENRE_ORDER).slice(0, 8)
      .map(g => `<button class="tile" data-type="genre" data-value="${esc(g)}">${esc(g)}</button>`).join('');
    // chart: 10 most recent
    const recent = [...TRACKS].sort((a, b) => (b.created_time || '').localeCompare(a.created_time || '')).slice(0, 10);
    $('#chart').innerHTML = groupTracks(recent).map((g, i) => chartRow(g, i + 1)).join('') || '<div class="empty">Nothing here yet.</div>';
  }
  const groups = groupTracks(viewTracks());
  $('#result-count').textContent =
    VIEW.type === 'recent' ? 'The newest tracks in the pool' :
    `${groups.length} song${groups.length === 1 ? '' : 's'}${searching ? ` matching “${QUERY}”` : ''}`;
  $('#track-list').innerHTML = groups.length
    ? groups.map(trackRow).join('')
    : '<div class="empty">No tracks match. Try another search.</div>';
}

function setView(type, value = '') {
  VIEW = { type, value };
  if (type !== 'profile') $('#profile-view').classList.add('hidden');
  renderSidebar();
  renderMain();
  closeSidebarMobile();
  window.scrollTo({ top: 0 });
}

/* ---------------- player ---------------- */
let NOW = null;          // track record currently loaded
let previewStart = null; // seconds, for visitor previews
function isPreview() { return !USER; }

function playTrack(id) {
  const t = TRACKS.find(x => x.id === id);
  if (!t) return;
  if (NOW && NOW.id === id && !audio.paused) { audio.pause(); return; }
  if (NOW && NOW.id === id && audio.src) { audio.play(); return; }
  NOW = t;
  previewStart = null;
  audio.src = streamUrl(t);
  audio.play().catch(() => toast('Could not stream that one — try Open in Drive from the download link.'));
  $('#p-title').textContent = t.title || t.name;
  $('#p-artist').textContent = t.artist || '';
  $('#slim-title').textContent = `${t.title || t.name} — ${t.artist || ''}`;
  const badge = $('#p-badge');
  badge.textContent = isPreview() ? '30 SEC PREVIEW' : 'MEMBER · FULL TRACK';
  badge.classList.toggle('preview', isPreview());
  const dl = $('#p-download');
  if (USER) { dl.href = downloadUrl(t); dl.classList.remove('hidden'); }
  else dl.classList.add('hidden');
  const player = $('#player');
  player.classList.remove('player-hidden', 'minimized');
  syncPlayIcons();
}
audio.addEventListener('loadedmetadata', () => {
  $('#p-dur').textContent = fmtTime(audio.duration);
  if (isPreview() && isFinite(audio.duration) && audio.duration > 45) {
    previewStart = Math.floor(audio.duration / 2);
    audio.currentTime = previewStart;
  }
});
audio.addEventListener('timeupdate', () => {
  if (isFinite(audio.duration) && audio.duration > 0) {
    $('#p-seek').value = Math.round((audio.currentTime / audio.duration) * 1000);
    $('#p-cur').textContent = fmtTime(audio.currentTime);
  }
  if (isPreview() && previewStart !== null && audio.currentTime > previewStart + 30) {
    audio.pause();
    toast('That was the 30-second preview. Members hear the full track — sign in or sign up.');
  }
});
audio.addEventListener('seeked', () => {
  if (isPreview() && previewStart !== null && audio.currentTime < previewStart - 1) {
    audio.currentTime = previewStart;
  }
});
audio.addEventListener('play', syncPlayIcons);
audio.addEventListener('pause', syncPlayIcons);
audio.addEventListener('ended', syncPlayIcons);
function syncPlayIcons() {
  const playing = !audio.paused && !audio.ended && !!NOW;
  $('#p-play').textContent = playing ? '❚❚' : '▶';
  $('#s-play').textContent = playing ? '❚❚' : '▶';
  $$('[data-play]').forEach(b => {
    const on = NOW && b.dataset.play === NOW.id;
    b.textContent = on && playing ? '❚❚' : '▶';
    b.classList.toggle('playing', !!(on && playing));
    const row = b.closest('.track, .chart-row, .version-row');
    if (row) row.classList.toggle('now-playing', !!on);
  });
}
$('#p-play').onclick = () => { if (NOW) audio.paused ? audio.play() : audio.pause(); };
$('#s-play').onclick = () => { if (NOW) audio.paused ? audio.play() : audio.pause(); };
$('#p-seek').addEventListener('input', e => {
  if (isFinite(audio.duration) && audio.duration > 0) {
    audio.currentTime = (e.target.value / 1000) * audio.duration;
  }
});
$('#p-min').onclick = () => $('#player').classList.add('minimized');
$('#p-max').onclick = () => $('#player').classList.remove('minimized');

/* ---------------- events: nav, search, tiles ---------------- */
document.addEventListener('click', e => {
  const play = e.target.closest('[data-play]');
  if (play) { e.stopPropagation(); playTrack(play.dataset.play); return; }
  const vb = e.target.closest('[data-versions]');
  if (vb) {
    const el = document.getElementById('v-' + CSS.escape(vb.dataset.versions));
    if (el) {
      el.classList.toggle('hidden');
      vb.textContent = `${vb.textContent.split(' ')[0]} versions ${el.classList.contains('hidden') ? '▾' : '▴'}`;
    }
    return;
  }
  const nav = e.target.closest('[data-type]');
  if (nav) {
    const v = nav.dataset.value;
    setView(nav.dataset.type, nav.dataset.type === 'region' ? v : v.toLowerCase());
    return;
  }
  const nv = e.target.closest('#side-nav .nav-item[data-view]');
  if (nv) setView(nv.dataset.view);
});
let searchTimer = null;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { QUERY = e.target.value.trim(); renderMain(); }, 120);
});
$('#sync-btn').onclick = async () => {
  toast('Syncing the library from Drive…', 60000);
  try {
    const r = await fetch('/api/sync', { method: 'POST' });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Sync failed');
    toast(`Sync done — ${j.meta.driveCount} tracks in the pool.`);
    await loadCatalog();
  } catch (err) { toast(err.message); }
};

/* ---------------- auth ---------------- */
function openAuth(which) {
  $('#auth-modal').classList.remove('hidden');
  switchAuth(which);
}
function closeAuth() { $('#auth-modal').classList.add('hidden'); }
function switchAuth(which) {
  $('#signin-form').classList.toggle('hidden', which !== 'signin');
  $('#signup-form').classList.toggle('hidden', which !== 'signup');
  $('#tab-signin').classList.toggle('active', which === 'signin');
  $('#tab-signup').classList.toggle('active', which === 'signup');
}
$('#tab-signin').onclick = () => switchAuth('signin');
$('#tab-signup').onclick = () => switchAuth('signup');
$$('#auth-modal [data-close]').forEach(b => b.onclick = closeAuth);
$('#auth-modal').addEventListener('click', e => { if (e.target.id === 'auth-modal') closeAuth(); });

async function submitAuth(form, url) {
  const err = $('.form-err', form);
  err.textContent = '';
  const body = Object.fromEntries(new FormData(form).entries());
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok) { err.textContent = j.error || 'Something went wrong.'; return; }
  USER = j.user;
  closeAuth();
  toast(`Welcome, ${USER.username || USER.email}. Full playback + downloads are on.`);
  renderSidebar(); renderMain();
}
$('#signin-form').addEventListener('submit', e => { e.preventDefault(); submitAuth(e.target, '/api/signin'); });
$('#signup-form').addEventListener('submit', e => { e.preventDefault(); submitAuth(e.target, '/api/signup'); });
async function signOut() {
  await fetch('/api/signout', { method: 'POST' });
  USER = null;
  toast('Signed out. Visitor previews are back on.');
  setView('all');
}

/* ---------------- profile ---------------- */
async function renderProfile() {
  const view = $('#profile-view');
  if (!USER) { view.innerHTML = '<div class="empty">Sign in to see your profile.</div>'; return; }
  const r = await fetch('/api/me');
  const j = await r.json();
  const mine = j.uploads || [];
  view.innerHTML = `
    <div class="profile-card">
      <h3>Your DJ Name</h3>
      <form id="djname-form">
        <label>DJ name (your username — sign-in is case sensitive)
          <input name="username" value="${esc(USER.username || '')}" placeholder="e.g. DJ Jason Craig">
        </label>
        <button class="gold-btn" type="submit">Save DJ Name</button>
      </form>
      <p style="margin-top:10px;color:var(--muted);font-size:13.5px">Signed in as ${esc(USER.email)}</p>
    </div>
    <div class="profile-card">
      <h3>Add Music — your uploads go live in the pool for everyone, credited to you</h3>
      <div id="dropzone" class="dropzone">Drag &amp; drop MP3s here, or tap to choose files</div>
      <input id="dz-input" type="file" accept=".mp3,audio/mpeg" multiple class="hidden">
    </div>
    <div class="profile-card">
      <h3>My Uploads (${mine.length})</h3>
      <div id="my-uploads">
        ${mine.length ? mine.map(u => `
          <div class="my-upload" data-id="${esc(u.id)}">
            <div class="u-info">
              <div class="u-title">${esc(u.title || u.name)}</div>
              <div class="u-sub">${esc(u.artist || '')} · ${fmtTime(u.duration_sec)} · uploaded ${new Date(u.created_time).toLocaleDateString()}</div>
            </div>
            <button class="small-btn" data-act="edit">Edit</button>
            <button class="small-btn" data-act="replace">Replace file</button>
            <button class="small-btn danger" data-act="remove">Remove</button>
            <input type="file" accept=".mp3,audio/mpeg" class="hidden rep-input">
            <form class="edit-form hidden">
              <input name="title" value="${esc(u.title || '')}" placeholder="Title">
              <input name="artist" value="${esc(u.artist || '')}" placeholder="Artist">
              <input name="genre" value="${esc(u.genre || '')}" placeholder="Genre">
              <input name="subgenre" value="${esc(u.subgenre || '')}" placeholder="Subgenre">
              <input name="bpm" value="${esc(u.bpm || '')}" placeholder="BPM">
              <input name="key" value="${esc(u.key || '')}" placeholder="Key">
              <button class="small-btn" type="submit">Save</button>
            </form>
          </div>`).join('') : '<p style="color:var(--muted)">No uploads yet — drop your first MP3 above.</p>'}
      </div>
    </div>`;

  $('#djname-form').addEventListener('submit', async e => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    const rr = await fetch('/api/me', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const jj = await rr.json();
    if (!rr.ok) return toast(jj.error || 'Could not save.');
    USER = jj.user;
    toast('DJ name saved.');
    renderSidebar();
  });

  const dz = $('#dropzone'), dzInput = $('#dz-input');
  dz.onclick = () => dzInput.click();
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('drag'); };
  dz.ondragleave = () => dz.classList.remove('drag');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('drag'); uploadFiles(e.dataTransfer.files); };
  dzInput.onchange = () => uploadFiles(dzInput.files);

  $$('#my-uploads .my-upload').forEach(row => {
    const id = row.dataset.id;
    const repInput = $('.rep-input', row);
    row.addEventListener('click', async e => {
      const act = e.target.dataset && e.target.dataset.act;
      if (act === 'edit') $('.edit-form', row).classList.toggle('hidden');
      if (act === 'replace') repInput.click();
      if (act === 'remove') {
        if (!confirm('Remove this upload from the pool?')) return;
        const rr = await fetch(`/api/uploads/${id}`, { method: 'DELETE' });
        if (rr.ok) { toast('Upload removed.'); await loadCatalog(); renderProfile(); }
        else toast('Could not remove it.');
      }
    });
    repInput.onchange = async () => {
      if (!repInput.files[0]) return;
      const fd = new FormData();
      fd.append('file', repInput.files[0]);
      toast('Replacing file…', 60000);
      const rr = await fetch(`/api/uploads/${id}/replace`, { method: 'POST', body: fd });
      const jj = await rr.json();
      if (!rr.ok) return toast(jj.error || 'Replace failed.');
      toast('File replaced.');
      await loadCatalog(); renderProfile();
    };
    $('.edit-form', row).addEventListener('submit', async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      const rr = await fetch(`/api/uploads/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const jj = await rr.json();
      if (!rr.ok) return toast(jj.error || 'Could not save.');
      toast('Details saved.');
      await loadCatalog(); renderProfile();
    });
  });
}
async function uploadFiles(files) {
  const list = [...files].filter(f => /\.mp3$/i.test(f.name));
  if (!list.length) return toast('MP3 files only.');
  for (const f of list) {
    toast(`Uploading ${f.name}…`, 60000);
    const fd = new FormData();
    fd.append('file', f);
    const r = await fetch('/api/upload', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) { toast(j.error || `Upload failed: ${f.name}`); continue; }
    toast(`Live in the pool: ${j.track.title || f.name} — credited to ${j.track.uploaded_by}.`);
  }
  await loadCatalog();
  renderProfile();
}

/* ---------------- chrome: theme, mobile menu ---------------- */
const savedTheme = localStorage.getItem('mdrp-theme');
if (savedTheme) document.body.dataset.theme = savedTheme;
function syncThemeIcon() { $('#theme-toggle').textContent = document.body.dataset.theme === 'night' ? '☀' : '☾'; }
syncThemeIcon();
$('#theme-toggle').onclick = () => {
  document.body.dataset.theme = document.body.dataset.theme === 'night' ? 'day' : 'night';
  localStorage.setItem('mdrp-theme', document.body.dataset.theme);
  syncThemeIcon();
};
function closeSidebarMobile() { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('on'); }
$('#menu-btn').onclick = () => { $('#sidebar').classList.add('open'); $('#scrim').classList.add('on'); };
$('#scrim').onclick = closeSidebarMobile;

/* ---------------- boot ---------------- */
async function loadCatalog() {
  const r = await fetch('/api/tracks');
  const j = await r.json();
  TRACKS = j.tracks || [];
  META = j.meta || {};
  if (j.user) USER = j.user;
  renderSidebar();
  renderMain();
  syncPlayIcons();
}
loadCatalog().catch(() => toast('Could not load the catalog.'));
