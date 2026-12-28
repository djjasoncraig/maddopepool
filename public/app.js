'use strict';
/* MAD DOPE RECORD POOL — client */
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => [...(el || document).querySelectorAll(s)];

let TRACKS = [];
let META = {};
let USER = null;
let VIEW = { type: 'all', value: '' };
let QUERY = '';
let PAGE_SIZE = 25;
let PAGE = 1;

const audio = $('#audio');

/* ---------------- helpers ---------------- */
/* BPMs display at the nearest whole number — no decimals. */
function fmtBpm(b) {
  if (b === null || b === undefined || b === '') return '';
  const n = parseFloat(b);
  return isNaN(n) ? String(b) : String(Math.round(n));
}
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
  // Songs display newest-added first by default.
  groups.sort((a, b) => (b.created || '').localeCompare(a.created || '') ||
    (a.title || '').localeCompare(b.title || ''));
  return groups;
}

/* ---------------- filtering / search ---------------- */
function haystack(t) {
  return [t.title, t.artist, t.genre, t.subgenre, fmtBpm(t.bpm), t.bpm, t.key, t.clean_dirty, t.name, t.region, t.area, t.version]
    .join(' ').toLowerCase();
}
/* Throwbacks (Jason, Dec 25): 2009 and older, plus anything tagged 90s
   or named as a throwback. */
function isThrowback(t) {
  const y = parseInt(t.year, 10);
  if (y && y <= 2009) return true;
  if ((t.subgenre || '').trim().toLowerCase() === '90s') return true;
  return /throwback/i.test(t.name || '');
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
  else if (VIEW.type === 'area') list = list.filter(t => (t.region || '') === 'North America' && (t.area || '') === VIEW.value);
  else if (VIEW.type === 'throwbacks') list = list.filter(isThrowback);
  else if (VIEW.type === 'uploader') list = list.filter(t => t.source === 'upload' && t.uploaded_by === VIEW.value);
  // Default order everywhere: latest added first.
  return list.filter(matchesQuery)
    .sort((a, b) => (b.created_time || '').localeCompare(a.created_time || '') ||
      (a.title || '').localeCompare(b.title || ''));
}

/* ---------------- sidebar ---------------- */
/* Jason, Dec 25: these are the only genres shown (top tiles + sidebar),
   in this order. Other genre tags stay on the songs themselves. */
const MAIN_GENRES = ['Hip-Hop', 'Top 40', 'Dance', 'Latin', 'R&B', 'Rock', 'Country'];
function mainGenreList() {
  const present = distinct('genre');
  return MAIN_GENRES.filter(m => present.some(p => p.toLowerCase() === m.toLowerCase()));
}
const REGION_ORDER = ['North America', 'South America', 'Europe', 'Africa', 'Asia', 'Australia', 'Middle East'];
/* Jason, Dec 25: North America opens into exactly these areas. */
const AREA_ORDER = ['East Coast', 'West Coast', 'South', 'Midwest'];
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
  $$('#side-nav .nav-item[data-view]').forEach(b =>
    b.classList.toggle('active', VIEW.type === b.dataset.view ||
      (b.dataset.view === 'editors' && VIEW.type === 'editor')));
  fill($('#nav-genres'), mainGenreList(), 'genre');
  fill($('#nav-subgenres'), distinct('subgenre'), 'subgenre');
  // Regions, with North America opening into its areas (dropdown).
  const regions = distinct('region', REGION_ORDER);
  const areasPresent = AREA_ORDER.filter(a => TRACKS.some(t => t.region === 'North America' && t.area === a));
  $('#nav-regions').innerHTML = regions.map(r => {
    let html = `<button class="nav-item ${VIEW.type === 'region' && VIEW.value === r ? 'active' : ''}" data-type="region" data-value="${esc(r)}">${esc(r)}</button>`;
    if (r === 'North America' && areasPresent.length) {
      html += `<div class="nav-sub">${areasPresent.map(a =>
        `<button class="nav-item ${VIEW.type === 'area' && VIEW.value === a ? 'active' : ''}" data-type="area" data-value="${esc(a)}">${esc(a)}</button>`).join('')}</div>`;
    }
    return html;
  }).join('');
  const lu = META.lastUpdated ? new Date(META.lastUpdated) : null;
  $('#last-updated').textContent = lu ? `Last updated ${lu.toLocaleDateString()} · ${lu.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
  renderAccount();
}
function renderAccount() {
  const box = $('#account-box');
  const topAccount = $('#top-account');
  if (topAccount) {
    topAccount.textContent = USER ? 'My Account' : 'Sign In / Sign Up';
    topAccount.onclick = () => USER ? setView('profile') : openAuth('signin');
  }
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

/* ---------------- editors (DJcity-style remixer pages) ---------------- */
function editorSlug(name) {
  return (name || '').toLowerCase().replace(/&/g, 'and').replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function editorsIndex() {
  const map = new Map();
  for (const t of TRACKS) {
    if (!t.editor) continue;
    if (!map.has(t.editor)) map.set(t.editor, { name: t.editor, ig: t.editor_ig || '' });
    else if (t.editor_ig && !map.get(t.editor).ig) map.get(t.editor).ig = t.editor_ig;
  }
  // Jason, Dec 27, 2026: editors without an Instagram are not listed.
  return [...map.values()].filter(e => e.ig).sort((a, b) => a.name.localeCompare(b.name));
}
function avatarHtml(name, cls) {
  const initials = name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  return `<span class="ed-avatar ${cls || ''}"><span class="ed-initials">${esc(initials)}</span><img src="avatar-${editorSlug(name)}.jpg" alt="" loading="lazy" onerror="this.remove()"></span>`;
}
function editorNameHtml(ed) {
  return ed.ig
    ? `<a class="editor-ig" href="https://instagram.com/${esc(ed.ig)}" target="_blank" rel="noopener">${esc(ed.name)}</a>`
    : esc(ed.name);
}
function renderEditorsList() {
  const eds = editorsIndex();
  $('#editors-view').innerHTML = `<div class="editors-grid">${eds.map(ed => `
    <div class="editor-card" data-editor="${esc(ed.name)}">
      ${avatarHtml(ed.name, 'ed-lg')}
      <div class="ed-name">${esc(ed.name)}</div>
      ${ed.ig ? `<div class="ed-ig">@${esc(ed.ig)}</div>` : ''}
    </div>`).join('')}</div>`;
}
function renderEditorProfile(name) {
  const ed = editorsIndex().find(e => e.name === name) || { name, ig: '' };
  if (!ed.ig) { renderEditorsList(); return; }
  const mine = TRACKS.filter(t => t.editor === name)
    .sort((a, b) => (b.created_time || '').localeCompare(a.created_time || '') ||
      (a.title || '').localeCompare(b.title || ''));
  const groups = mine.map(t => ({
    key: 'ed-' + t.id, title: coreTitle(t.title), artist: t.artist,
    primary: t, versions: [t], created: t.created_time
  }));
  $('#editors-view').innerHTML = `
    <button class="ghost-btn" data-back-editors>← All Editors</button>
    <div class="editor-head">
      ${avatarHtml(name, 'ed-xl')}
      <div>
        <h2 class="editor-name">${editorNameHtml(ed)}</h2>
        ${ed.ig ? `<a class="editor-ig ed-handle ig-pill" href="https://instagram.com/${esc(ed.ig)}" target="_blank" rel="noopener">Instagram · @${esc(ed.ig)} ↗</a>` : ''}
      </div>
    </div>
    <div class="editor-tracks">${groups.map(trackRow).join('')}</div>`;
}

/* ---------------- track rendering ---------------- */
function metaLine(t) {
  const bits = [];
  if (t.bpm) bits.push(`<b>${esc(fmtBpm(t.bpm))}</b> BPM`);
  if (t.genre) bits.push(esc(t.genre));
  if (t.key) bits.push(`Key <b>${esc(t.key)}</b>`);
  bits.push(fmtTime(t.duration_sec));
  return bits.join(' · ');
}
/* Whose edit/remix is it — the name links to the editor's profile page
   on this site; their Instagram lives on that profile page
   (Jason, Dec 25). */
function editorCreditHtml(t) {
  if (!t.editor) return '';
  const kind = t.editor_kind || '';
  // No Instagram, no editor page — the credit prints as plain text.
  const nameHtml = t.editor_ig
    ? `<a class="editor-link" data-editor-link="${esc(t.editor)}">${esc(t.editor)}</a>`
    : esc(t.editor);
  return `${nameHtml}${kind ? ' ' + esc(kind) : ''}`;
}
function versionLabel(t) {
  const cd = t.clean_dirty ? ` · ${esc(t.clean_dirty)}` : '';
  if (t.editor) {
    const kind = t.editor_kind || '';
    const introSuffix = t.version === 'Intro' && !/intro/i.test(kind) ? ' · Intro' : '';
    return `${editorCreditHtml(t)}${cd}${introSuffix}`;
  }
  return `${esc(t.version || 'Original')}${cd}`;
}
function playBtn(t, cls) {
  return `<button class="${cls}" data-play="${esc(t.id)}" aria-label="Play">▶</button>`;
}
function dlBtn(t) {
  if (!USER) return '';
  return `<a class="dl-btn" href="${esc(downloadUrl(t))}" download title="Download">⬇</a>`;
}
/* DJcity-style grouping: songs sit under the date they were added,
 * newest day first. A group's date is its newest version's add date,
 * bucketed in El Paso time. */
function addedDayKey(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch (e) { return ''; }
}
function addedDayLabel(iso) {
  if (!iso) return 'Date unknown';
  try {
    return new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Denver', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  } catch (e) { return 'Date unknown'; }
}
function groupAddedIso(g) {
  let best = '';
  for (const v of g.versions) if ((v.created_time || '') > best) best = v.created_time || '';
  return best || (g.primary && g.primary.created_time) || '';
}
function rowsWithDateHeads(groups) {
  let html = '', lastKey = null;
  for (const g of groups) {
    const iso = groupAddedIso(g);
    const key = addedDayKey(iso) || 'unknown';
    if (key !== lastKey) {
      html += `<div class="date-head">${esc(addedDayLabel(iso))}</div>`;
      lastKey = key;
    }
    html += trackRow(g);
  }
  return html;
}
function trackRow(g) {
  const p = g.primary;
  const multi = g.versions.length > 1;
  const credit = p.source === 'upload' && p.uploaded_by
    ? `<div class="t-credit">Uploaded by <a class="editor-link" data-uploader-link="${esc(p.uploaded_by)}">${esc(p.uploaded_by)}</a></div>`
    : (!multi && p.editor ? `<div class="t-credit">${editorCreditHtml(p)}</div>` : '');
  const versionsHtml = multi ? `
    <div class="versions hidden" id="v-${CSS.escape(g.key)}">
      ${g.versions.map(v => `
        <div class="version-row" data-track-id="${esc(v.id)}">
          ${playBtn(v, 'v-play')}
          <span class="v-label">${versionLabel(v)}</span>
          <span class="v-meta">${metaLine(v)}</span>
          ${dlBtn(v)}
        </div>`).join('')}
    </div>` : '';
  return `
  <div class="track" data-group="${esc(g.key)}" data-track-id="${esc(p.id)}">
    <div class="track-main lib-grid">
      ${playBtn(p, 'play-btn')}
      <div class="c-title">
        <span class="t-title">${esc(g.title)}</span>
        ${credit}
      </div>
      <div class="c-artist t-artist">${esc(g.artist || '')}</div>
      <div class="c-bpm">${esc(fmtBpm(p.bpm))}</div>
      <div class="c-genre">${esc(p.genre || '')}</div>
      <div class="c-key">${esc(p.key || '')}</div>
      <div class="c-time">${fmtTime(p.duration_sec)}</div>
      <div class="c-act">${multi ? `<button class="versions-btn" data-versions="${esc(g.key)}">${g.versions.length} versions ▾</button>` : dlBtn(p)}</div>
    </div>
    ${versionsHtml}
  </div>`;
}
function renderMain() {
  const isProfile = VIEW.type === 'profile';
  const isEditors = VIEW.type === 'editors';
  const isEditor = VIEW.type === 'editor';
  const isSong = VIEW.type === 'song';
  $('#song-view').classList.toggle('hidden', !isSong);
  $('#profile-view').classList.toggle('hidden', !isProfile);
  $('#editors-view').classList.toggle('hidden', !(isEditors || isEditor));
  $('#track-list').classList.toggle('hidden', isProfile || isEditors || isEditor || isSong);
  const libHead = $('#lib-head');
  if (libHead) libHead.classList.toggle('hidden', isProfile || isEditors || isEditor || isSong);
  $('#home-sections').classList.toggle('hidden', isProfile || isSong);
  $('#sticky-top').classList.toggle('hidden', isSong);
  $('#genre-tiles').classList.toggle('hidden', isProfile || isSong);
  if (isSong) { renderSongPage(VIEW.value); return; }
  if (isProfile) { renderProfile(); return; }

  // Genre bar stays at the top in every view: All first, Throwbacks last.
  const allTile = `<button class="tile ${VIEW.type === 'all' ? 'active' : ''}" data-type="all">All</button>`;
  const throwTile = `<button class="tile ${VIEW.type === 'throwbacks' ? 'active' : ''}" data-type="throwbacks">Throwbacks</button>`;
  $('#genre-tiles').innerHTML = allTile + mainGenreList()
    .map(g => `<button class="tile ${VIEW.type === 'genre' && VIEW.value === g.toLowerCase() ? 'active' : ''}" data-type="genre" data-value="${esc(g)}">${esc(g)}</button>`).join('') + throwTile;

  if (isEditors || isEditor) {
    $('#home-sections').classList.add('hidden');
    if (isEditors) {
      $('#view-title').textContent = 'Editors';
      $('#view-title').classList.remove('hidden');
      renderEditorsList();
    } else {
      $('#view-title').classList.add('hidden');
      renderEditorProfile(VIEW.value);
    }
    return;
  }

  const searching = QUERY.length > 0;
  const isHome = VIEW.type === 'all' && !searching;
  $('#home-sections').classList.toggle('hidden', !isHome);
  $('#view-title').classList.toggle('hidden', isHome);
  if (!isHome) {
    $('#view-title').textContent =
      VIEW.type === 'genre' ? titleCase(VIEW.value) :
      VIEW.type === 'subgenre' ? VIEW.value :
      VIEW.type === 'region' ? VIEW.value :
      VIEW.type === 'area' ? VIEW.value :
      VIEW.type === 'throwbacks' ? 'Throwbacks' :
      VIEW.type === 'uploader' ? `Uploads by ${VIEW.value}` :
      `Search: “${QUERY}”`;
  }
  const groups = groupTracks(viewTracks());
  const pageCount = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
  PAGE = Math.min(PAGE, pageCount);
  const start = (PAGE - 1) * PAGE_SIZE;
  const visibleGroups = groups.slice(start, start + PAGE_SIZE);
  $('#track-list').innerHTML = visibleGroups.length
    ? rowsWithDateHeads(visibleGroups)
    : '<div class="empty">No tracks match. Try another search.</div>';
  const pager = $('#catalog-pagination');
  if (pager) {
    pager.innerHTML = groups.length ? `
      <div class="page-size">
        <span>SONGS PER VIEW</span>
        ${[25,50,100,200].map(n => `<button class="page-size-btn ${PAGE_SIZE === n ? 'active' : ''}" data-page-size="${n}" aria-pressed="${PAGE_SIZE === n}">${n}</button>`).join('<span class="page-divider">|</span>')}
      </div>
      <div class="page-nav">
        <span class="page-count">Showing ${start + 1}–${Math.min(start + PAGE_SIZE, groups.length)}</span>
        <button class="small-btn" data-page-step="-1" ${PAGE <= 1 ? 'disabled' : ''}>← Previous</button>
        <span class="page-number">Page <input id="page-jump" class="page-jump" type="number" min="1" max="${pageCount}" value="${PAGE}" aria-label="Go to page"> of ${pageCount}</span>
        <button class="small-btn" data-page-step="1" ${PAGE >= pageCount ? 'disabled' : ''}>Next →</button>
      </div>` : '';
    const pj = $('#page-jump');
    if (pj) {
      const jump = () => {
        const n = parseInt(pj.value, 10);
        if (!Number.isFinite(n)) { pj.value = PAGE; return; }
        PAGE = Math.min(pageCount, Math.max(1, n));
        renderMain();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
      pj.addEventListener('change', jump);
      pj.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); jump(); } });
    }
  }
}

function setView(type, value = '') {
  PAGE = 1;
  VIEW = { type, value };
  if (type !== 'profile') $('#profile-view').classList.add('hidden');
  renderSidebar();
  renderMain();
  closeSidebarMobile();
  window.scrollTo({ top: 0 });
}
function songGroupForTrack(id) {
  return groupTracks(TRACKS).find(g => g.versions.some(v => String(v.id) === String(id))) || null;
}
function openSongPage(id, push = true) {
  const group = songGroupForTrack(id);
  if (!group) return;
  const routeId = group.primary.id;
  if (push) history.pushState({ song: String(routeId) }, '', '#song/' + encodeURIComponent(routeId));
  VIEW = { type: 'song', value: String(routeId) };
  renderMain();
  closeSidebarMobile();
  window.scrollTo({ top: 0 });
}
function renderSongPage(id) {
  const group = songGroupForTrack(id);
  const root = $('#song-view');
  if (!group) {
    root.innerHTML = '<div class="empty">This song could not be found in the library.</div><button class="small-btn" data-song-back>← Back to tracks</button>';
    return;
  }
  root.innerHTML = [
    '<button class="small-btn song-back" data-song-back>← Back to tracks</button>',
    '<div class="song-detail-head"><div class="song-kicker">MAD DOPE RECORD POOL · SONG PAGE</div>',
    '<h2>' + esc(group.title) + '</h2><div class="song-artist">' + esc(group.artist || '') + '</div>',
    '<div class="song-count">' + group.versions.length + ' ' + (group.versions.length === 1 ? 'version' : 'versions') + ' available</div></div>',
    '<h3 class="song-versions-title">AVAILABLE VERSIONS</h3><div class="song-version-list">',
    group.versions.map(v => '<div class="song-version" data-track-id="' + esc(v.id) + '">' +
      playBtn(v, 'v-play') + '<div class="song-version-info"><div class="song-version-name">' +
      esc(v.version || 'Original') + (v.clean_dirty ? ' · ' + esc(v.clean_dirty) : '') +
      '</div><div class="song-version-meta">' + metaLine(v) + (v.editor ? ' · Edited by ' + esc(v.editor) : '') +
      '</div></div>' + (USER ? '<a class="dl-btn" href="' + esc(downloadUrl(v)) + '" download title="Download version">⬇</a>' :
      '<span class="member-note">Member download</span>') + '</div>').join(''),
    '</div>'
  ].join('');
}

/* ---------------- player ---------------- */
let NOW = null;
const playHistory = [];
let navFromHistory = false;
let previewStart = null;
function shufflePool() {
  const visible = viewTracks();
  return visible.length ? visible : TRACKS;
}
function playRandom() {
  const pool = shufflePool();
  if (!pool.length) { toast('No tracks are available yet.'); return; }
  let pick = pool[Math.floor(Math.random() * pool.length)];
  if (pool.length > 1 && NOW) {
    let attempts = 0;
    while (pick.id === NOW.id && attempts++ < 12) pick = pool[Math.floor(Math.random() * pool.length)];
  }
  playTrack(pick.id);
}
/* Back / skip: skip jumps to the next track (the player's random flow);
 * back restarts the song if it's underway, otherwise returns to the
 * track played before this one. */
function playNext() { playRandom(); }
function playPrev() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  while (playHistory.length) {
    const prevId = playHistory.pop();
    if (NOW && String(prevId) === String(NOW.id)) continue;
    if (!TRACKS.some(x => String(x.id) === String(prevId))) continue;
    navFromHistory = true;
    playTrack(prevId);
    navFromHistory = false;
    return;
  }
  audio.currentTime = 0;
}
function isPreview() { return !USER; }
function updatePlayerLinks(t) {
  const title = t.title || t.name || 'Untitled';
  const artist = t.artist || '';
  ['p-title','slim-title'].forEach(id => {
    const el = $('#' + id);
    el.textContent = id === 'slim-title' ? `${title} — ${artist}` : title;
    el.href = '#song/' + encodeURIComponent(t.id);
    el.dataset.playingLink = t.id;
  });
}
function playTrack(id) {
  const t = TRACKS.find(x => String(x.id) === String(id));
  if (!t) return;
  if (NOW && String(NOW.id) === String(id) && !audio.paused) { audio.pause(); return; }
  if (NOW && String(NOW.id) === String(id) && audio.src) { audio.play().catch(() => {}); return; }
  if (NOW && String(NOW.id) !== String(id) && !navFromHistory) {
    playHistory.push(NOW.id);
    if (playHistory.length > 100) playHistory.shift();
  }
  NOW = t;
  previewStart = null;
  audio.src = streamUrl(t);
  updatePlayerLinks(t);
  $('#p-artist').textContent = t.artist || '';
  $('#p-badge').textContent = isPreview() ? '30 SEC PREVIEW' : 'MEMBER · FULL TRACK';
  $('#p-badge').classList.toggle('preview', isPreview());
  const dl = $('#p-download');
  if (USER) { dl.href = downloadUrl(t); dl.classList.remove('hidden'); }
  else dl.classList.add('hidden');
  $('#player').classList.remove('minimized');
  audio.play().catch(() => toast('Could not stream that track. Please try again.'));
  syncPlayIcons();
  const bpmEl = $('#p-bpm');
  if (bpmEl) bpmEl.textContent = t.bpm ? Number(t.bpm).toFixed(1) : '—';
  loadWaveform(t);
}
function jumpToPlayingTrack(id) {
  const track = TRACKS.find(x => String(x.id) === String(id));
  if (!track) return;
  QUERY = '';
  const search = $('#search');
  if (search) search.value = '';
  setView('all');
  requestAnimationFrame(() => {
    let row = document.querySelector(`[data-track-id="${CSS.escape(String(id))}"]`);
    if (row && row.classList.contains('version-row')) {
      const versions = row.closest('.versions');
      if (versions) versions.classList.remove('hidden');
    }
    if (!row) row = document.querySelector(`[data-track-id="${CSS.escape(String(track.id))}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.add('track-jump-highlight');
      setTimeout(() => row.classList.remove('track-jump-highlight'), 1800);
    }
  });
}
audio.addEventListener('loadedmetadata', () => {
  $('#p-dur').textContent = fmtTime(audio.duration);
  const tot = $('#p-total'); if (tot) tot.textContent = fmtTenths(audio.duration);
  const rem0 = $('#p-remaining'); if (rem0) rem0.textContent = fmtTenths(audio.duration);
  if (isPreview() && isFinite(audio.duration) && audio.duration > 45) {
    previewStart = Math.floor(audio.duration / 2);
    audio.currentTime = previewStart;
  }
});
audio.addEventListener('timeupdate', () => {
  if (isFinite(audio.duration) && audio.duration > 0) {
    $('#p-seek').value = Math.round((audio.currentTime / audio.duration) * 1000);
    $('#p-cur').textContent = fmtTime(audio.currentTime);
    const el = $('#p-elapsed'); if (el) el.textContent = fmtTenths(audio.currentTime);
    const rem = $('#p-remaining'); if (rem) rem.textContent = fmtTenths(Math.max(0, audio.duration - audio.currentTime));
  }
  if (isPreview() && previewStart !== null && audio.currentTime >= previewStart + 30) {
    previewStart = null;
    playRandom();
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
audio.addEventListener('ended', () => playRandom());
function syncPlayIcons() {
  const playing = !audio.paused && !audio.ended && !!NOW;
  $('#p-play').textContent = playing ? '❚❚' : '▶';
  $('#s-play').textContent = playing ? '❚❚' : '▶';
  $$('[data-play]').forEach(b => {
    const on = NOW && b.dataset.play === String(NOW.id);
    b.textContent = on && playing ? '❚❚' : '▶';
    b.classList.toggle('playing', !!(on && playing));
    const row = b.closest('.track, .chart-row, .version-row');
    if (row) row.classList.toggle('now-playing', !!on);
  });
}
$('#p-play').onclick = () => {
  if (!NOW) { playRandom(); return; }
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
};
$('#s-play').onclick = () => {
  if (!NOW) { playRandom(); return; }
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
};
$('#p-prev').onclick = playPrev;
$('#p-next').onclick = playNext;
$('#s-prev').onclick = playPrev;
$('#s-next').onclick = playNext;
$('#p-seek').addEventListener('input', e => {
  if (isFinite(audio.duration) && audio.duration > 0) {
    audio.currentTime = (e.target.value / 1000) * audio.duration;
  }
});
$('#p-min').onclick = () => $('#player').classList.add('minimized');
$('#p-max').onclick = () => $('#player').classList.remove('minimized');
document.addEventListener('click', e => {
  const link = e.target.closest('[data-playing-link]');
  if (link) {
    e.preventDefault();
    openSongPage(link.dataset.playingLink);
  }
});
window.addEventListener('popstate', () => {
  const match = location.hash.match(/^#song\/(.+)$/);
  if (match) openSongPage(decodeURIComponent(match[1]), false);
  else { VIEW = { type: 'all', value: '' }; renderMain(); }
});

/* ---------------- events: nav, search, tiles ---------------- */
document.addEventListener('click', e => {
  const pageSize = e.target.closest('[data-page-size]');
  if (pageSize) { PAGE_SIZE = Number(pageSize.dataset.pageSize); PAGE = 1; renderMain(); return; }
  const pageStep = e.target.closest('[data-page-step]');
  if (pageStep) { PAGE = Math.max(1, PAGE + Number(pageStep.dataset.pageStep)); renderMain(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  const backSong = e.target.closest('[data-song-back]');
  if (backSong) {
    history.pushState({}, '', location.pathname + location.search);
    VIEW = { type: 'all', value: '' };
    renderSidebar(); renderMain(); window.scrollTo({ top: 0 });
    return;
  }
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
  const bk = e.target.closest('[data-back-editors]');
  if (bk) { setView('editors'); return; }
  const edl = e.target.closest('[data-editor-link]');
  if (edl) { setView('editor', edl.dataset.editorLink); return; }
  const upl = e.target.closest('[data-uploader-link]');
  if (upl) { setView('uploader', upl.dataset.uploaderLink); return; }
  const edCard = e.target.closest('[data-editor]');
  if (edCard && !e.target.closest('a')) { setView('editor', edCard.dataset.editor); return; }
  const tg = e.target.closest('[data-navtoggle]');
  if (tg) { toggleNavSection(tg); return; }
  const nav = e.target.closest('[data-type]');
  if (nav) {
    if (nav.dataset.type === 'all') { setView('all'); return; }
    if (nav.dataset.type === 'throwbacks') { setView('throwbacks'); return; }
    const v = nav.dataset.value;
    const keepCase = nav.dataset.type === 'region' || nav.dataset.type === 'area';
    setView(nav.dataset.type, keepCase ? v : v.toLowerCase());
    return;
  }
  const nv = e.target.closest('#side-nav .nav-item[data-view]');
  if (nv) setView(nv.dataset.view);
});
let searchTimer = null;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (VIEW.type === 'editors' || VIEW.type === 'editor' || VIEW.type === 'uploader') { VIEW = { type: 'all', value: '' }; renderSidebar(); }
    PAGE = 1;
    QUERY = e.target.value.trim(); renderMain();
  }, 120);
});
/* Sidebar dropdown sections (Genres / Subgenres / Regions) */
function toggleNavSection(btn) {
  const body = document.getElementById(btn.dataset.navtoggle);
  if (!body) return;
  const closed = body.classList.toggle('hidden');
  btn.classList.toggle('collapsed', closed);
  try {
    const saved = JSON.parse(localStorage.getItem('mdrp-nav') || '{}');
    saved[btn.dataset.navtoggle] = !closed;
    localStorage.setItem('mdrp-nav', JSON.stringify(saved));
  } catch (err) {}
}
try {
  const savedNav = JSON.parse(localStorage.getItem('mdrp-nav') || '{}');
  for (const [id, open] of Object.entries(savedNav)) {
    const body = document.getElementById(id);
    const btn = document.querySelector(`[data-navtoggle="${id}"]`);
    if (body && btn && !open) { body.classList.add('hidden'); btn.classList.add('collapsed'); }
  }
} catch (err) {}
/* The library syncs itself from Drive automatically — no Sync button. */
/* Add Music uploads happen on the site itself (files are sent to Drive
 * behind the scenes) — never a link out to Drive. */
let pendingUpload = false;
$('#add-music').onclick = () => {
  if (!USER) {
    pendingUpload = true;
    toast('Sign in to add music — uploads happen right here on the site.');
    openAuth('signin');
    return;
  }
  setView('profile');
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
  if (!r.ok) {
    // Account store wiped by a site update (free hosting): recreate the
    // account with the same email + password instead of dead-ending.
    if (url === '/api/signin' && j.code === 'NO_ACCOUNT'
        && (body.identifier || '').includes('@') && (body.password || '').length >= 8) {
      const r2 = await fetch('/api/signup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: body.identifier, password: body.password, username: '' })
      });
      const j2 = await r2.json();
      if (r2.ok) {
        USER = j2.user;
        closeAuth();
        toast('Your account had been cleared by a site update — recreated it with the same email and password. You are signed in.');
        renderSidebar(); renderMain();
        if (pendingUpload) { pendingUpload = false; setView('profile'); }
        return;
      }
    }
    err.textContent = j.error || 'Something went wrong.'; return;
  }
  USER = j.user;
  closeAuth();
  toast(`Welcome, ${USER.username || USER.email}. Full playback + downloads are on.`);
  renderSidebar(); renderMain();
  if (pendingUpload) { pendingUpload = false; setView('profile'); }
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
        <label>DJ name (your username — you can also sign in with it)
          <input name="username" value="${esc(USER.username || '')}" placeholder="e.g. DJ Jason Craig">
        </label>
        <button class="gold-btn" type="submit">Save DJ Name</button>
      </form>
      <p style="margin-top:10px;color:var(--muted);font-size:13.5px">Signed in as ${esc(USER.email)}</p>
    </div>
    <div class="profile-card">
      <h3>Add Music — your uploads go live in the pool for everyone, credited to you</h3>
      <div id="dropzone" class="dropzone">Drag &amp; drop MP3s here, or tap to choose files</div>
      ${USER.email === 'iamjasoncraig@gmail.com' ? '<p class="up-drive"><a href="/api/drive/connect">Connect Google Drive</a> — one-time setup so uploads from this site land in the pool\'s Drive folder.</p>' : ''}
      <input id="dz-input" type="file" accept=".mp3,audio/mpeg" multiple class="hidden">
    </div>
    <div class="profile-card">
      <h3>My Uploads</h3>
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
              <input name="bpm" value="${esc(fmtBpm(u.bpm))}" placeholder="BPM">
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
function closeSidebarMobile() { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('on'); document.body.classList.remove('side-open'); syncSideToggle(); }
$('#menu-btn').onclick = () => toggleSidebar();
$('#scrim').onclick = closeSidebarMobile;

/* Left menu: expands left-to-right (never a dropdown). The toggle tab stays
 * visible at the center of the left edge in both states and rides the
 * menu's edge — Jason, Dec 26, 2026. */
function sideIsOpen() {
  return window.innerWidth <= 820
    ? $('#sidebar').classList.contains('open')
    : !document.body.classList.contains('menu-closed');
}
function syncSideToggle() {
  const b = $('#side-toggle');
  if (b) b.textContent = sideIsOpen() ? '❮' : '❯';
}
function toggleSidebar() {
  if (window.innerWidth <= 820) {
    const open = $('#sidebar').classList.toggle('open');
    $('#scrim').classList.toggle('on', open);
    document.body.classList.toggle('side-open', open);
  } else {
    document.body.classList.toggle('menu-closed');
  }
  syncSideToggle();
}
$('#side-toggle').onclick = toggleSidebar;
window.addEventListener('resize', () => {
  if (window.innerWidth <= 820) document.body.classList.remove('menu-closed');
  else closeSidebarMobile();
  syncSideToggle();
});
syncSideToggle();

/* ---------------- boot ---------------- */
async function loadCatalog() {
  const r = await fetch('/api/tracks');
  const j = await r.json();
  TRACKS = j.tracks || [];
  META = j.meta || {};
  if (j.user) USER = j.user;
  renderSidebar();
  const songRoute = location.hash.match(/^#song\/(.+)$/);
  if (songRoute) {
    VIEW = { type: 'song', value: decodeURIComponent(songRoute[1]) };
  }
  renderMain();
  syncPlayIcons();
}
loadCatalog().catch(() => toast('Could not load the catalog.'));

/* ---------------- Serato-style waveform deck (Jason, Dec 26) ----------------
 * Full-color scrolling waveform like Serato's deck display: peaks colored by
 * frequency content (bass = red/orange, mids = green, highs = blue/white),
 * fixed center playhead, click/drag to seek. Peaks are computed once per
 * track from the streamed file and cached; playback is never blocked on it. */
function fmtTenths(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${sec < 10 ? '0' : ''}${sec.toFixed(1)}`;
}
const WAVE_PX_PER_SEC = 20;               // scrolling speed of the waveform
const waveCache = new Map();              // track id -> {canvas, duration}
let waveLoadingFor = null;
let waveAnim = null;

async function loadWaveform(t) {
  const cv = $('#p-wave');
  if (!cv || !t) return;
  const key = String(t.id);
  if (waveCache.has(key)) { drawWave(); return; }
  if (waveLoadingFor === key) return;
  waveLoadingFor = key;
  drawWaveLoading();
  try {
    const res = await fetch(streamUrl(t));
    if (!res.ok) throw new Error('stream fetch failed');
    const buf = await res.arrayBuffer();
    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const decoded = await new AC(2, 1, 44100).decodeAudioData(buf);
    const peaks = computeBandPeaks(decoded);
    const off = renderWaveform(peaks, decoded.duration);
    waveCache.set(key, { canvas: off, duration: decoded.duration });
    if (waveCache.size > 6) waveCache.delete(waveCache.keys().next().value);
  } catch (e) {
    waveCache.set(key, { canvas: null, duration: 0 }); // don't retry a bad file every play
  } finally {
    if (waveLoadingFor === key) waveLoadingFor = null;
    drawWave();
  }
}

/* Split the track into low / mid / high bands with one-pole filters and take
 * per-column peaks — the same idea Serato uses to color its waveforms. */
function computeBandPeaks(decoded) {
  const sr = decoded.sampleRate;
  const len = decoded.length;
  const ch0 = decoded.getChannelData(0);
  const ch1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : ch0;
  const cols = Math.max(1, Math.floor(decoded.duration * WAVE_PX_PER_SEC));
  const per = Math.floor(len / cols);
  const low = new Float32Array(cols), mid = new Float32Array(cols), high = new Float32Array(cols);
  const aLow = 1 - Math.exp(-2 * Math.PI * 200 / sr);
  const aMid = 1 - Math.exp(-2 * Math.PI * 2500 / sr);
  let lpLow = 0, lpMid = 0;
  for (let c = 0; c < cols; c++) {
    let pl = 0, pm = 0, ph = 0;
    const start = c * per, end = Math.min(len, start + per);
    for (let i = start; i < end; i++) {
      const x = (ch0[i] + ch1[i]) * 0.5;
      lpLow += aLow * (x - lpLow);
      lpMid += aMid * (x - lpMid);
      const l = Math.abs(lpLow), m = Math.abs(lpMid - lpLow), h = Math.abs(x - lpMid);
      if (l > pl) pl = l;
      if (m > pm) pm = m;
      if (h > ph) ph = h;
    }
    low[c] = pl; mid[c] = pm; high[c] = ph;
  }
  return { low, mid, high, cols };
}

function renderWaveform(peaks, duration) {
  const H = 64;
  const off = document.createElement('canvas');
  off.width = Math.max(1, peaks.cols);
  off.height = H;
  const g = off.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, off.width, H);
  const midY = H / 2;
  for (let x = 0; x < peaks.cols; x++) {
    const l = peaks.low[x], m = peaks.mid[x], h = peaks.high[x];
    const amp = Math.min(1, Math.sqrt(l * l + m * m + h * h) * 1.6);
    if (amp <= 0.003) continue;
    const total = l + m + h || 1;
    const r = Math.round(255 * Math.min(1, (l / total) * 1.7));
    const gg = Math.round(255 * Math.min(1, (m / total) * 1.5));
    const b = Math.round(255 * Math.min(1, (h / total) * 1.9));
    g.fillStyle = `rgb(${r},${gg},${b})`;
    const half = Math.max(1, amp * (midY - 1));
    g.fillRect(x, midY - half, 1, half * 2);
  }
  return off;
}

function drawWaveLoading() {
  const cv = $('#p-wave');
  if (!cv) return;
  const w = cv.clientWidth || 300, h = 64;
  if (cv.width !== w) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = 'rgba(247,181,0,.8)';
  g.font = '12px sans-serif';
  g.textAlign = 'center';
  g.fillText('BUILDING WAVEFORM…', cv.width / 2, cv.height / 2 + 4);
}

function drawWave() {
  const cv = $('#p-wave');
  if (!cv || !NOW) return;
  const entry = waveCache.get(String(NOW.id));
  const w = cv.clientWidth || 300, h = 64;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, h);
  if (!entry) { if (waveLoadingFor === String(NOW.id)) drawWaveLoading(); return; }
  if (!entry.canvas) return;
  const centerX = Math.floor(w / 2);
  const srcX = audio.currentTime * WAVE_PX_PER_SEC - centerX;
  const sX = Math.max(0, srcX), dX = Math.max(0, -srcX);
  const sW = Math.min(entry.canvas.width - sX, w - dX);
  if (sW > 0) {
    g.imageSmoothingEnabled = false;
    g.drawImage(entry.canvas, sX, 0, sW, 64, dX, 0, sW, h);
  }
  // dim the part already played (left of the playhead), Serato-style
  g.fillStyle = 'rgba(0,0,0,.38)';
  g.fillRect(0, 0, centerX, h);
  // fixed center playhead
  g.fillStyle = '#f7b500';
  g.fillRect(centerX, 0, 1.5, h);
}

function waveLoop() {
  drawWave();
  drawPlatter();
  if (!audio.paused && !audio.ended) waveAnim = requestAnimationFrame(waveLoop);
  else waveAnim = null;
}
audio.addEventListener('play', () => { if (!waveAnim) waveAnim = requestAnimationFrame(waveLoop); });
audio.addEventListener('pause', drawWave);
audio.addEventListener('seeked', drawWave);
audio.addEventListener('ended', drawWave);

/* Rotating platter display, Serato-style: one revolution per 1.8s of
 * playback (33 RPM), marker at the top, BPM in the center label. The angle
 * follows the song position, so seeking spins it to the right spot. */
function drawPlatter() {
  const s = $('#p-dial-rot');
  if (s) s.style.transform = `rotate(${((audio.currentTime % 1.8) / 1.8) * 360}deg)`;
}
audio.addEventListener('seeked', drawPlatter);
audio.addEventListener('pause', drawPlatter);
window.addEventListener('resize', drawWave);

(function initWaveSeek() {
  const cv = $('#p-wave');
  if (!cv) return;
  let dragging = false;
  const seekFromEvent = e => {
    if (!isFinite(audio.duration) || !audio.duration) return;
    const rect = cv.getBoundingClientRect();
    const offsetSec = (e.clientX - rect.left - rect.width / 2) / WAVE_PX_PER_SEC;
    audio.currentTime = Math.max(0, Math.min(audio.duration - 0.05, audio.currentTime + offsetSec));
  };
  cv.addEventListener('pointerdown', e => { dragging = true; cv.setPointerCapture(e.pointerId); seekFromEvent(e); });
  cv.addEventListener('pointermove', e => { if (dragging) seekFromEvent(e); });
  cv.addEventListener('pointerup', () => { dragging = false; });
  cv.addEventListener('pointercancel', () => { dragging = false; });
})();

/* ---------------- CarPlay / lock-screen Now Playing ----------------
 * A website can't be a true CarPlay app (Apple limits those to approved
 * native apps), but the system Now Playing works for web audio: publish
 * the song to the Media Session so the car screen shows title/artist and
 * the steering-wheel / dash controls drive the player. */
if ('mediaSession' in navigator) {
  const publishNowPlaying = () => {
    if (!NOW) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: NOW.title || NOW.name || 'Mad Dope',
        artist: NOW.artist || '',
        album: 'MAD DOPE RECORD POOL'
      });
    } catch (e) {}
  };
  audio.addEventListener('play', () => {
    publishNowPlaying();
    try { navigator.mediaSession.playbackState = 'playing'; } catch (e) {}
  });
  audio.addEventListener('pause', () => {
    try { navigator.mediaSession.playbackState = 'paused'; } catch (e) {}
  });
  audio.addEventListener('loadedmetadata', publishNowPlaying);
  audio.addEventListener('timeupdate', () => {
    try {
      if (isFinite(audio.duration) && audio.duration > 0 && navigator.mediaSession.setPositionState) {
        navigator.mediaSession.setPositionState({
          duration: audio.duration, playbackRate: audio.playbackRate || 1,
          position: Math.min(audio.currentTime, audio.duration)
        });
      }
    } catch (e) {}
  });
  try {
    navigator.mediaSession.setActionHandler('play', () => audio.play().catch(() => {}));
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => playRandom());
    navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
    navigator.mediaSession.setActionHandler('seekto', d => { if (d && d.seekTime != null) audio.currentTime = d.seekTime; });
  } catch (e) {}
}
