# MAD DOPE RECORD POOL — Standalone Site

Jason's own record pool as a real, self-hosted web app: Node.js + Express,
no Muse frame, no Muse branding, no frozen "public copy." **One live
site** — signed-out visitors and signed-in members use the same pool, the
same live catalog, the same search and player. The only difference is
Jason's access rules:

- **Visitors** (not signed in): full catalog browse, instant search
  (title / artist / genre / **subgenre** / BPM / key / clean-dirty /
  filename), genre tiles, sidebar Genres / Subgenres / Regions, Recently
  Added chart, version dropdowns — and **30-second previews from the
  middle of the song**.
- **Members** (signed in): **full playback, downloads, and uploads.**

The catalog updates the moment a sync runs or a member uploads — for
everyone, visitors included. There is no snapshot or export step.

Music files themselves stay in the **MAD DOPE RECORD POOL folder on
Google Drive**; the site streams/downloads them from Drive. Member
uploads are stored through one swappable storage module (see below).

---

## Run it locally

```bash
cd standalone
npm install
npm run seed     # build the catalog from Drive + library metadata
npm start        # http://localhost:4173  (PORT env var changes the port)
```

- `npm run seed` scans the Drive pool folder and writes `data/tracks.json`.
  It needs the hatch Google Workspace CLI (`/opt/hatch/bin/hatch_gws_cli`)
  — i.e. Jason's machine / this VM, where his Google account is connected.
- The server also **self-heals**: if it boots with an empty catalog
  (fresh deploy, wiped disk), it rebuilds the catalog from Drive in the
  background instead of serving an empty pool.

## How the data works

Everything is plain JSON files under `data/` — no database to run:

| File | What it holds |
|---|---|
| `data/tracks.json` | The catalog: Drive tracks (merged from the Drive folder listing + `catalog.json` + `unassigned-batch2.json` + the Serato `library_index.json`) plus member uploads, and meta (last updated, counts). **Committed to git on purpose** — it's the seed the free host boots with. |
| `data/users.json` | Member accounts: email, DJ name (username), **scrypt-hashed** passwords (salted, never plain). Not committed. |
| `data/sessions.json` | Sign-in sessions (30-day, httpOnly cookie). Not committed. |

**Screening rules** (applied to everything entering the public catalog,
uploads included): no UTEP in artist/title/filename, no drops, no sound
FX, nothing under 60 seconds.

**Accounts**

- Sign-up: email + password (8+ chars); DJ name optional at sign-up,
  settable/editable any time on the profile page.
- Sign-in: ONE field — email **or** DJ name — plus password.
- **Sign-in is case sensitive**, for the identifier and the password,
  and both forms say so in plain text. `TestDJ` and `testdj` are
  different sign-ins.
- Profile page: drag-and-drop MP3 upload zone. Uploads go live in the
  pool for everyone immediately, credited **"Uploaded by \<DJ name\>"**.
  Members can edit their uploads' details, replace/upgrade the file,
  or remove them — from the same profile page.

**Upload storage is one swappable module: `lib/storage.js`.**
Today it stores uploaded MP3s on local disk (`uploads/`, served at
`/media/...`). To make uploads permanent on a free host, swap that one
module's internals for Google Drive uploads into the pool folder —
the catalog already treats Drive files as first-class tracks, so
nothing else changes. Drive upload needs OAuth / service-account
credentials for Jason's Google account, which is why local disk is
the shipped default.

**Sync Library** (sidebar button, `POST /api/sync`) re-scans the Drive
folder and refreshes the catalog, preserving member uploads. On hosts
without the hatch CLI it can't scan Drive — see the deploy notes.

---

## DEPLOY — the free path ($0 hosting, $0 domain, $0/month)

The designed-for target is **Render's free web service tier**:

- **$0 forever for this use**: free instance, no credit card required
  to sign up or run a free service.
- **Free subdomain**: `https://maddopepool.onrender.com`
  (you pick the name when you create the service; HTTPS included).
- Verified against Render's published free tier (Dec 2026): 512 MB RAM,
  0.1 CPU, 750 free instance hours/month per workspace, 5 GB outbound
  bandwidth/month. This app is deliberately light (Express + a JSON
  file) and fits comfortably.

### Steps

1. **Put this `standalone/` folder in a GitHub repo** (free GitHub
   account). Commit `data/tracks.json` with it — that's the catalog
   the site boots with. (`data/users.json` and `data/sessions.json`
   are git-ignored; accounts are created live on the site.)
2. **Create a free Render account** at render.com — no credit card.
3. **New → Web Service** (or New → Blueprint and point it at the repo —
   `render.yaml` in this folder already carries these settings):
   - Runtime: **Node**
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: **Free**
   - Name: `maddopepool` → your address is `maddopepool.onrender.com`
4. Deploy. Render sets `PORT` itself; the app already reads it.
5. **Keeping the catalog fresh on the free host:** the in-app Sync
   button scans Drive through the hatch CLI, which only exists on
   Jason's machines. On Render, refresh the catalog by running
   `npm run seed` on Jason's machine and pushing the updated
   `data/tracks.json` — Render redeploys automatically on push, free.
   (Member uploads and sign-ins on the live site are always instant;
   this only affects newly added Drive files.)
   The permanent fix, when wanted, is swapping `lib/drive-scan.js`
   for a direct Google Drive API scan using a free Google Cloud
   service account — no cost, just setup.

### Environment variables

| Variable | Needed? | Notes |
|---|---|---|
| `PORT` | Set by Render automatically | Local default: `4173` |
| `MDRP_DRIVE_FOLDER_ID` | Optional | Defaults to the MAD DOPE RECORD POOL folder id |
| `MDRP_GWS_CLI` | Optional | Path to the Drive CLI used by seed/sync on Jason's machines |
| `MDRP_POOL_DIR` / `MDRP_LIBRARY_INDEX` | Optional | Where seed/sync find `catalog.json`, `unassigned-batch2.json`, and the Serato library index |

### Honest free-tier limits (know these going in)

- **Sleep**: a free Render service sleeps after ~15 minutes with no
  visitors. The next visit wakes it — expect roughly a **one-minute
  wait** on that first load, then it's fast again.
- **Ephemeral disk**: Render wipes the local filesystem on every
  restart, spin-down, and redeploy. Consequences for this app:
  - The **catalog survives** — it ships in the repo as
    `data/tracks.json` and is rebuilt from that on every boot.
  - **Member accounts and member uploads stored on local disk do
    not survive a restart on the free tier.** Accounts would need to
    be re-created and uploads re-uploaded after a wipe. This is the
    one real caveat of $0 hosting, and it's exactly what the
    `lib/storage.js` swap (uploads → Google Drive) plus moving
    `data/users.json` to a free hosted store would fix later — both
    are contained changes, neither needs a rewrite.
- **Bandwidth**: 5 GB/month free. Drive tracks stream from Google,
  not from Render, so normal browsing/preview traffic is light;
  member uploads served from the app are what count against it.
- A custom domain (your own `.com`) is the only piece that would ever
  cost money (the domain itself, ~$10–15/yr at a registrar). Render
  attaches custom domains free — it's optional, not needed, and not
  part of this free path.

### Optional later upgrade: Google sign-in

Email/DJ-name + password auth is the shipped default and is complete.
If Jason later wants "Sign in with Google," that's an add-on, not a
replacement: create a free Google Cloud project, enable the Drive /
OAuth consent screen, add the client id/secret as env vars
(`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), and wire the callback
into `lib/auth.js`. Nothing about the catalog or uploads changes.

---

## Layout

```
server.js            Express app: API, auth, uploads, sync, static site
lib/catalog-core.js  Catalog merge + Jason's screening + region rules
lib/drive-scan.js    Drive folder scan (hatch CLI) — swap point for Drive API
lib/sources.js       Loads catalog.json / batch2 / Serato index for merges
lib/auth.js          Accounts, scrypt passwords, sessions (case sensitive)
lib/storage.js       Upload storage — THE swappable module (local disk today)
lib/store.js         Tiny JSON-file store for data/
scripts/seed.js      npm run seed — builds data/tracks.json
public/              The site: index.html, app.js, style.css
data/                tracks.json (committed) · users.json · sessions.json
uploads/             Member-uploaded MP3s (local storage implementation)
render.yaml          Render free-tier blueprint
```
