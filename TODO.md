# Snail Wrangler — implementation plan

Expanding `abs-organizer` from a single-purpose AudioBookshelf tool into **Snail Wrangler**, a
multi-library media organizer covering Audiobooks, Movies, TV shows and Music.

Everything below is a checklist. Phases are ordered so each one ships something that works and
leaves the 147-test suite green. Read the **Decisions** and **Why a database** sections first —
they are the load-bearing choices the rest of the plan assumes.

---

## Decisions locked in

| Question | Decision | Consequence |
|---|---|---|
| Name | **Snail Wrangler** | `package.json` name/productName/appId, CLAUDE.md, README, userData dir migration |
| Tagline | "A calmer home lab starts here" (from the mock) | Home screen copy |
| Storage | **SQLite** via Node's built-in `node:sqlite` | Requires Electron ≥ 40; no native modules |
| Electron | **33 → 44** (Node 24.18.1) | Verified: `node:sqlite` present, FTS5 + json1 compiled in |
| Renaming files | **Yes, per media type** — TV and Music need it; the mocks already show it | Becomes a declared capability, not a global rule |
| Movies/TV target layout | One organizer, Plex/Jellyfin conventions, selectable per library | Needs the path-template engine |
| Second media type | **Movies** (folder-per-movie) — keeps the folder-only invariant while the plugin seam is proven | Flat-file movies wait for Phase 7 |
| Metadata cache keys | Namespaced by provider | Fixes the `abbey road\|the beatles` collision before it can happen |

### Verified facts (don't re-litigate these)

- Electron 44 ships Node 24.18.1 and `require('node:sqlite')` works inside it — probed directly.
- `json_extract` and FTS5 are both compiled into that build.
- No native module, no `electron-rebuild`, no prebuilt download step. `git clone && npm install
  && npm start` stays true, which was a hard requirement.
- `node:sqlite` is still flagged **experimental** upstream: it emits a stability warning and the
  API could shift. Mitigation is Phase 1's single `db/index.js` wrapper — if it ever breaks,
  swapping in `better-sqlite3` touches one file (at the cost of a native build step).

---

## Why a database

The current storage is three JSON files plus `moves.log`. Each one breaks in a specific way once
there is more than one library:

- **`session.json` is rewritten whole on every flush.** For 1,097 audiobooks that is already a
  multi-megabyte rewrite, which is why the flush is time-based rather than per-item. An 18,472-track
  music library makes that untenable.
- **It is single-valued.** One library path, one scan. Switching from Audiobooks to Music would
  destroy the audiobook scan.
- **Every count is computed in the renderer** by iterating the whole array — filter counts, issue
  counts, duplicate grouping. That is a full in-memory copy of the library in the renderer process.
- **The cache key space is shared.** `${title}|${author}` and a bare numeric id will collide across
  providers the moment a second one exists.
- **The home screen needs cross-library aggregates** — item count, issue count, last scan, per card,
  without loading four full sessions.

One SQLite file, `snail-wrangler.db`, in `app.getPath('userData')`. WAL mode. Opened once in the
main process; the renderer never sees it and keeps talking over IPC.

**`moves.log` stays exactly where it is** — a plain append-only file next to each library. It is the
portable undo record: if the database is lost or the app is uninstalled, the log still says what
happened to those folders. The DB mirrors it for the History screen; the log stays authoritative.

---

## Phase 0 — Rename and re-platform

*Small, mechanical, do it first so every later path is already correct.*

- [x] Upgrade Electron `^33.4.0` → `^44.0.0` in `devDependencies`
  - [x] `npm start` still launches; check `titleBarStyle: 'hiddenInset'`, the CSP header hook in
        `src/main/index.js`, `setPermissionRequestHandler`, and `sandbox: true` still behave
        — verified over CDP: React mounts under the dev CSP, the sandboxed preload bridge exposes
        all 23 channels, `getCurrentPosition` is denied, and window chrome measures 0px
  - [x] Bump `electron-builder` if needed; `npm run dist:dir` must still produce an app
        — 26.15.3 was already current; produces `Snail Wrangler.app`, signed, on Electron 44
- [x] Add `"engines": { "node": ">=22" }` to `package.json`
- [x] Rename in `package.json`: `name` → `snail-wrangler`, `productName` → `Snail Wrangler`,
      `appId` → `com.snailengineering.snail-wrangler`, update `description`
- [x] **userData migration** — this is the part that bites. Electron derives the userData directory
      from `name` in dev and `productName` when packaged, so renaming orphans the existing
      `metadata-cache.json` (1,899 paid-for lookups) and `moves.log` history pointer
  - [x] On startup, if the new userData dir has no `snail-wrangler.db` and no migrated marker, look
        for `~/Library/Application Support/abs-organizer` **and** `.../ABS Organizer` (plus the
        Windows/Linux equivalents) and copy `settings.json`, `session.json`, `metadata-cache.json` across
  - [x] Leave the old directory intact — copy, never move
  - [x] Write an `app_setting` marker so it only ever runs once — **written as a file**,
        `userdata-migration.json`. Phase 1 revisited folding it into `app_setting` and it is the
        wrong move: this copy has to happen *before* the database is opened, so its marker cannot
        live inside it. The presence of `snail-wrangler.db` is a second guard. The separate
        JSON-import marker (Phase 1) is an `app_setting` row as planned
- [x] Update `CLAUDE.md` to describe the multi-media tool (`AGENTS.md` is a symlink, so it follows)
- [x] Update `README` / repo description; **decide separately** whether to rename the GitHub repo
      (`homepage` and `repository` fields need it if so) — README written (the repo never had one).
      **Decided: rename locally now, leave GitHub until the end.** `homepage` and `repository` still
      point at `abs-organizer`; see Phase 10
- [x] Change the `User-Agent` in `src/main/http.js` from `abs-organizer/0.1.0` to
      `snail-wrangler/0.2.0 (+https://github.com/SnailEngineering/...)` — MusicBrainz will later
      *require* a contactable UA, so get the shape right now — the version comes from
      `package.json` so it can never drift

**Done when:** app launches on Electron 44, tests pass, an existing install's cache survives the rename.
✅ **Done.** 155 tests pass (147 baseline + 8 new). The real install's `settings.json`, `session.json`
and `metadata-cache.json` were copied into `~/Library/Application Support/snail-wrangler/` on first
launch, with the old directory untouched, and the second launch correctly did nothing.

---

## Phase 1 — SQLite foundation

*No user-visible change. Audiobooks stays the only media type. The tests are the net.*

- [x] `src/main/db/index.js` — `open(dbPath)`, returns a connection with pragmas set:
      `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`
  - [x] Takes an explicit path; **must not `require('electron')`** so tests can open a temp DB
        without the `Module._load` stub the existing tests use
- [x] `src/main/db/migrations/` — ordered array of SQL strings, applied inside a transaction and
      tracked with `PRAGMA user_version`. Migration 001 = the full schema in Appendix A, plus two
      columns it needed to keep behaviour identical — see the note under Appendix A
- [x] Repository modules, one per table group, all taking the db handle:
  - [x] `db/repo/settings.js` — global key/value
  - [x] `db/repo/libraries.js`
  - [x] `db/repo/scans.js`
  - [x] `db/repo/items.js` — including the batched write path
  - [x] `db/repo/cache.js` — replaces `metadata-cache.js`
  - [x] `db/repo/moves.js` — mirrors `moves.log`
- [x] **Rewrite the enrichment write path.** The flush timer, `pendingWrites` map, `FLUSH_INTERVAL_MS`
      and `FLUSH_MAX_PENDING` in `ipc.js` all exist to work around whole-file rewrites. Replace with a
      prepared `UPDATE` inside a transaction every N items. Delete the workaround and its comments
- [x] **The cache moves into the DB entirely** — `metadata-cache.json` is imported and retired.
      `AUTOSAVE_EVERY` and the `unsaved` counter in `metadata-cache.js` go with it: they exist only
      because a write meant rewriting all 717 KB, roughly forty times over a cold scan. Each
      `set` becomes one indexed upsert, and a scan wraps its writes in a transaction
- [x] **Namespace the cache.** `(provider, key_type, key)` composite key. `key_type` is `'id'` or
      `'search'`. Preserve current semantics exactly:
  - [x] 90-day staleness, stale *hits* served with `stale: true`, stale *misses* re-fetched
  - [x] `region_unavailable` never cached as a permanent negative
- [x] **Store relative paths, not absolute.** `item.rel_path` only; absolute paths are derived from
      `library.root_path` at use. Today's session stores absolute paths, so remounting the NAS at a
      different point invalidates a scan. Fix it while the schema is being written
- [x] Tests:
  - [x] Migrations apply from empty and are idempotent
  - [x] JSON import produces the expected row counts from a fixture
  - [x] Cache: an audiobook `search` key and a music `search` key with identical text don't collide
  - [x] Port `metadata-cache.test.js` onto the new repo, keeping every staleness assertion — every
        staleness case survives verbatim. Four cases did not: they asserted the autosave threshold,
        the pending-write counter and the explicit `save()` flush, all of which describe the
        whole-file-rewrite workaround this phase deletes. One case replaces them: a write is
        readable from a reopened database immediately
- [x] Delete `src/main/store.js` and `src/main/metadata-cache.js` once nothing imports them
      (`atomic.js` stays — `moves.log` and any remaining JSON still want atomic writes)

### First-run migration from the JSON files

Runs once, on the first launch that finds no migration marker. **Guard on an explicit
`app_setting` marker written in the same transaction as the import** — not on "the database has
never been initialized". Those come apart: a crash or a quit partway through the import leaves an
initialized DB with half the data and no way to retry. A marker written with the rows means a
failed import rolls back whole and runs again next launch.

Measured against the real install (1,097 books, 2.4 MB of JSON) before planning any of this:

- [x] `settings.json` → one `library` row (media_type `audiobooks`, root from `libraryPath`,
      `options.region`) + global settings
- [x] `metadata-cache.json` → `metadata_cache` rows. 988 `byAsin` entries as
      `('audnexus','id',asin)`, 911 `bySearch` as `('audnexus','search',"title|author")`.
      **Carry `fetchedAt` across verbatim** — re-stamping them with the import time would silently
      reset the 90-day staleness clock and make three-month-old records look fresh
- [x] `session.json` → one `scan` row plus its `item`, `issue` and `skipped` rows, and
      `approvedPaths` → `item.approved`. This is the expensive thing in the file: classifications,
      issues, diffs and proposals for 1,097 items, which is a ~16-minute rebuild if discarded
- [x] **Hand-edited items** (`edited: true`) — the one thing in `session.json` that exists nowhere
      else. Import `metadata` onto the item with `edited = 1`, and **never into `metadata_cache`.**
      A hand edit is a per-item override that deliberately disagrees with the API record; writing it
      to the shared cache would overwrite a correct upstream answer. The live example:

      cache  → "Lux", series "Texas Reckoners series", position 1   (from Audible)
      edit   → "Lux", series "Reckoners",              position 4   (hand-corrected)

- [x] **Backfill any ASIN in `session.json` that isn't already in `metadata_cache`**, stamped with
      `session.scannedAt` rather than the import time. Today this recovers **zero** rows — the cache
      is write-through, so every hit including search-resolved ones lands in `byAsin` at the moment
      it resolves, and all 1,053 books with metadata are already covered. It is worth including
      anyway because it costs about fifteen lines and covers the one state a user can reach with a
      single button: **Clear cache leaves `session.json` holding the only copy of those lookups**
- [x] Rename the source files to `*.migrated` afterwards — copy semantics, never delete
- [x] Take a `db.backup()` snapshot before the import runs — written to `snail-wrangler.db.pre-import`
- [x] Tests: fixture-driven import producing expected row counts; a hand-edited item lands on the
      item and not in the cache; `fetchedAt` is preserved, not reset; an import that throws
      partway leaves no marker and no rows

**Done when:** the app behaves identically, all state lives in SQLite, an existing install migrates
silently on first launch, tests still pass.
✅ **Done.** 212 tests pass. The real install imported on first launch: 1 library, 1,097 items, 2
skipped, 1 hand edit, 988 cache ids and 911 search keys — the numbers this plan predicted, with zero
backfilled, as predicted. Every field of all 1,097 books was diffed against the original
`session.json` and is identical. Scan → enrich → approve → execute → history → undo, and the edit
drawer's preview and rebuild, were each driven end to end against a scratch library.

---

## Phase 2 — Multi-library data model

*Still audiobooks-only in the UI, but nothing in the core assumes a single library any more.*

- [ ] Every IPC handler that touches library state takes a `libraryId`
- [ ] `settings:get`/`settings:set` split into **global** (theme, concurrency) and **per-library**
      (root path, region, provider credentials, layout template)
- [ ] Scans are per library. Scanning Music must not disturb an Audiobooks scan in progress or at rest
- [ ] Keep the last N scans per library (N = 3), prune older ones on scan completion
- [ ] Approvals carry across rescans by `rel_path`; preflight still re-validates that the proposal is
      unchanged, so a carried-over approval can never execute a stale proposal
- [ ] **Move counting and filtering into SQL.** The renderer stops holding the whole library:
  - [ ] `items:counts(scanId)` → one row of filter counts from `GROUP BY` over `issue`
  - [ ] `items:page(scanId, filter, query, limit, offset)` → the visible slice only
  - [ ] Keep the `FILTERS` semantics identical; each filter becomes a `WHERE` fragment
  - [ ] `LibraryView.jsx` switches to paged/windowed rendering. This is the change that makes an
        18,000-item music library viable, so it is worth doing here rather than retrofitting later
  - [ ] Duplicate grouping (`shared/duplicates.mjs`) needs a scan-wide query, not a page — expose it
        as its own IPC call returning just the groups
- [ ] Keyboard triage (`useListNavigation.js`) must keep working across page boundaries
- [ ] Tests: per-library isolation, filter SQL matches the old JS predicates for a fixture library

**Done when:** two libraries can exist in the DB simultaneously with independent scans, and the
audiobook UI is driven entirely by paged queries.

---

## Phase 3 — The home screen

*Build the mock. This is the first visible change and it's useful on its own.*

- [ ] **Theming.** The mocks ship both palettes; the app is dark-only today
  - [ ] Lift the token sets from `design-sprint/mock.css` into `src/renderer/index.css`
        (`:root` for dark, `[data-theme="light"]` for light) and reconcile with the existing
        `--surface-2` / `--primary` / `--danger` names used across the components
  - [ ] Theme setting: system / light / dark, persisted in global settings
  - [ ] Set `backgroundColor` on the `BrowserWindow` per theme so launches don't flash
- [ ] `HomeView.jsx` from `design-sprint/home-screen.js`:
  - [ ] Brand mark (the snail SVG) and header
  - [ ] Library cards: media-type icon, display name, service label, root path, status pill,
        four metrics, and per-card actions
  - [ ] Empty state — no libraries yet, one prominent "Add library"
  - [ ] "Add another library" affordance at the end of the list
- [ ] **Add-library flow:** pick media type → pick root folder → name it → optional provider config.
      Validate the folder exists and is readable; warn (don't block) if it's already a library root
- [ ] Library card metrics come from one aggregate query per library. Decided set, matching the mock:
      **item count, issue count, last scanned, and one type-specific metric** (cached lookups for
      audiobooks, duplicates for movies, episodes for TV, albums for music)
- [ ] Card states: `never scanned`, `scanning`, `needs attention`, `clean`, and
      **`not configured`** (e.g. Movies with no TMDB key) — the last one matters, TMDB won't work
      without user input
- [ ] Media types not yet implemented render as **coming soon** cards, driven by a `status` field on
      the registry entry rather than hardcoded
- [ ] Library settings screen: rename, change root, change layout template, provider credentials,
      clear cache, remove library (never touches files on disk — say so in the UI)
- [ ] Routing in `App.jsx` grows to: `home | library | scanning | executing | summary | history |
      settings`. No router dependency; the existing `view` state is enough
- [ ] `LibraryConfig.jsx` is largely superseded — fold the region picker and cache stats into the
      per-library settings screen

**Done when:** the app opens on the home screen, an audiobook library can be added, opened, scanned
and executed end to end, and the other three types show as coming soon.

---

## Phase 4 — The media-type registry

*The refactor. Audiobooks stays the only implementation; the seam is what's being built.*

- [ ] `src/main/media/index.js` — registry keyed by media type id
- [ ] Interface each type implements:

```js
{
  id: 'audiobooks',
  label: 'Audiobooks',
  service: 'Audible metadata',
  status: 'ready',                      // 'ready' | 'beta' | 'coming-soon'
  icon: '<path …/>',
  roles: ['author', 'series', 'book'],  // names the path components for the diff UI
  capabilities: {
    unit: 'folder',                     // 'folder' | 'file'
    renamesFiles: false,                // hard guard, enforced in preflight + executor
    needsCredentials: false,
  },
  templates: [{ id, label, pattern }],  // layout presets
  filters: [{ id, label, help, where }],// `where` is the SQL fragment from Phase 2
  detectItem(dir, entries, subdirs, depth),   // → item | 'recurse' | 'skip'
  identify(item, cache, opts),                // → { metadata, matchScore }
  computeIssues(item, metadata, diff),        // → issues[]
}
```

- [ ] Move audiobook-specific code under `src/main/media/audiobooks/`:
      `audnexus.js`, `audible.js`, `asin.js`, `classifier.js`, `issues.js`, and the audio-extension
      / disc-set rules currently living in `scanner.js`
- [ ] **Generalise the scanner.** `scanner.js` keeps the iterative async walk, the `MAX_DEPTH` guard,
      the `skipped` reporting and the progress callback; the "is this a book?" decision moves out to
      `detectItem`. The disc-set detection (`DISC_PART_RE`, `isDiscSet`) is audiobook logic and goes
      with it
- [ ] **Vocabulary rename** in the core: `book` → `item` throughout `ipc.js`, `preflight.js`,
      `executor.js`, `structure.js`, `history.js`, the IPC channel names (`metadata:book` →
      `metadata:item`) and the renderer (`BookCard` → `ItemCard`). Audiobook words stay inside the
      audiobook plugin
- [ ] `structure.js` becomes role-driven: `describeLocation` takes the `roles` array instead of
      hardcoding author/series/book. The `## - Title [ASIN]` parsing moves into the audiobook plugin
      as its own name parser
- [ ] Renderer reads `filters`, `roles` and labels from the registry over IPC — `LibraryView`'s
      `FILTERS` array and `PathDiff`'s component labels stop being audiobook-specific
- [ ] Conformance test: every registered type implements the full interface with the right shapes
- [ ] Re-point the existing tests at their new module paths; **the 147 assertions should survive
      essentially unchanged** — if one has to be weakened, the abstraction is wrong

**Done when:** nothing user-visible has changed, and adding a media type means adding a directory.

---

## Phase 5 — Path templates

*Replaces `buildProposal`'s hardcoded layout. Audiobooks benefits immediately.*

- [ ] Template engine: `{author}/{series?}/{position:02} - {title}{ [asin]}`
  - [ ] Token substitution with padding (`:02`) and optional groups (`?` skips the whole segment
        when empty)
  - [ ] Literal text inside a token group is dropped with the token (` [asin]` vanishes when there's
        no ASIN — matching current behaviour)
  - [ ] **Sanitize per path segment after substitution**, and sanitize the assembled folder name as a
        whole exactly as `buildProposal` does today — a separator arriving via a hand-entered ASIN
        must not become a directory boundary
- [ ] Presets per media type; per-library override stored in `library.layout`
- [ ] Live preview in library settings against a real item from the last scan
- [ ] Port audiobooks onto the engine; `test/structure.test.js` and the audnexus proposal tests must
      pass untouched
- [ ] Preserve the `acceptableTitles` / `keepTitle` behaviour — a folder already using either the
      short or the full official title is left alone

**Done when:** the audiobook layout is expressed as a template, and changing it in settings changes
the proposals.

---

## Phase 6 — Movies (folder-per-movie)

*First real second type. Chosen because it keeps the folder-only invariant intact.*

- [ ] TMDB provider under `src/main/media/movies/`
  - [ ] API key in per-library settings; `needsCredentials: true` drives the home card's
        "not configured" state
  - [ ] Rate limiting through the existing `rateLimiter`; cache under provider `tmdb`
  - [ ] Search by title + year, fetch by id, normalize to the common metadata shape
- [ ] Folder-name parser: title, year, and the noise to strip — resolution, source, codec, release
      group, edition tags (`Extended`, `Director's Cut`, `Final Cut`)
- [ ] `detectItem`: a folder holding video files is a movie. Video extension set; ignore sample files
      and extras subfolders (`Behind The Scenes`, `Featurettes`, …) rather than treating them as movies
- [ ] Classifications: `clean`, `missing_year`, `wrong_title`, `edition_in_title`, `duplicate`,
      `no_folder` *(flat file — detected and reported now, fixable in Phase 7)*, `anomaly`
- [ ] Templates: `{title} ({year})` and `{title} ({year}) {imdb-{imdbId}}` presets for Plex/Jellyfin
- [ ] Duplicate detection keyed on TMDB id, with the same keep-one-copy flow audiobooks uses
- [ ] Tests: parser against a corpus of real-world folder names, classification, proposal building

**Done when:** a movie library scans, proposes, previews and executes, reusing the diff, preflight,
executor, journal and undo unchanged.

---

## Phase 7 — File-level operations

*This is where the original safety invariant is deliberately, narrowly relaxed. Do it as its own
phase, with tests, before anything depends on it.*

- [ ] `capabilities.renamesFiles` is enforced in **two** places: preflight rejects any file operation
      from a type that hasn't declared it, and the executor asserts the same. A test proves an
      audiobook item can never produce a file op
- [ ] `executor.moveFile()` alongside `moveFolder()`; `moves.log` entries gain a `kind` field
      (`'folder' | 'file'`). Older entries without it read as `'folder'`
- [ ] **Sidecar handling.** A video's subtitles, `.nfo`, artwork and chapter files must move and
      rename with it. Group sidecars by basename and treat the set as one operation; a partial
      rename leaves a library worse than it found it
- [ ] Preflight checks for files: extension preserved, destination free, case-only renames on
      case-insensitive filesystems, source still present and still a file, no cross-device rename
- [ ] Undo covers file renames, sidecars included
- [ ] UI: an item can show child rows (the files inside it) with their own proposed names, and
      approval is per item, not per file
- [ ] Movies: flat-file libraries become fixable — `no_folder` proposes creating `Title (Year)/` and
      moving the file (plus sidecars) into it, as an explicit opt-in per library
- [ ] Document the change in `CLAUDE.md` and the README: **audiobooks still never touch files inside
      a folder**; the ABS content-hash promise is unchanged. File renaming is opt-in per media type

**Done when:** file renames work, are journalled, are undoable, and are provably impossible for
audiobooks.

---

## Phase 8 — TV shows

- [ ] Provider: TMDB TV (reuses the Phase 6 key) or TVDB — pick one and keep the cache namespaced
- [ ] Three-level hierarchy — show / season / episode — using `item.parent_item_id`
- [ ] Episode parsing: `S01E01`, `1x01`, `S01E01E02` (multi-episode), `S00` specials, absolute
      numbering, date-based episodes
- [ ] Per the mock: **specials and multi-episode files are excluded from bulk actions.** Individually
      approvable, never swept up in a bulk approve
- [ ] Templates: `{show} ({year})/Season {season:02}/{show} - S{season:02}E{episode:02} - {title}`
      with Plex and Jellyfin presets
- [ ] Season folder normalisation: `S01`, `Season1`, `season 01` → `Season 01`
- [ ] Missing-metadata state — an episode file that matches no known episode is reported, never guessed
- [ ] Tests: episode parser corpus, hierarchy building, multi-episode exclusion from bulk selection

---

## Phase 9 — Music

*Last, because it's the hardest: two identification sources and the worst edge cases.*

- [ ] Tag reading via `music-metadata` (pure JS, no native build — keeps clone-and-run true).
      Note it is **ESM-only**, so the CJS main process needs a dynamic `import()`
- [ ] Two-stage identification: **tags first, MusicBrainz second.** Tags are usually more reliable
      than the path, which inverts the audiobook assumption that the folder name is the only signal
- [ ] MusicBrainz provider: contactable `User-Agent` (required by their policy), 1 req/s, cached
      under provider `musicbrainz`
- [ ] Edge cases, each its own classification: Various Artists, compilations, multi-disc sets,
      remasters, live albums, box sets
- [ ] Album folder is the move unit; track renaming rides on Phase 7
- [ ] Templates: `{albumArtist}/{year} - {album}/{disc?}{track:02} - {title}`
- [ ] Performance pass at 18,000+ items: scan progress, paged rendering, tag-read concurrency

---

## Phase 10 — Ship

- [ ] **App icon.** `design-sprint/app-icon-maybe.png` is the chosen direction — a snail shell
      spiral fused with a stack of folder tabs, in the app's purple/magenta on deep purple. Four
      alternates sit in `design-sprint/icon-options/`. Prep needed before it can ship:
  - [ ] The source is **1254×1254 RGB with no alpha channel** and the rounded-square is baked in
        against black. macOS will render those corners as black — the corners must be made
        transparent, and the artwork inset to Apple's icon grid rather than bleeding to the edge
  - [ ] Export `build/icon.png` at 1024×1024 with alpha; electron-builder generates the `.icns`,
        `.ico` and Linux sizes from it
  - [ ] Reuse the spiral as the in-app brand mark, replacing the inline SVG snail lifted from
        `design-sprint/home-screen.js`
- [ ] **Rename the GitHub repo** `abs-organizer` → `snail-wrangler` (deferred here from Phase 0),
      then update `homepage`, `repository` and the `User-Agent` URL in `src/main/http.js`, and
      `git remote set-url origin` locally
- [ ] DMG background for the new name
- [ ] README rewrite: what it does, the four types, the safety model, how undo works
- [ ] First-run experience: no libraries, clear next step
- [ ] Verify `git clone && npm install && npm start` on a clean machine — the whole point
- [ ] `npm run dist` for macOS / Windows / Linux under the new appId
- [ ] Bump to `0.2.0`

---

## Appendix A — Schema (migration 001)

```sql
CREATE TABLE app_setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL              -- JSON
);

CREATE TABLE library (
  id          INTEGER PRIMARY KEY,
  media_type  TEXT NOT NULL,       -- 'audiobooks' | 'movies' | 'tv' | 'music'
  name        TEXT NOT NULL,       -- user-facing display name
  root_path   TEXT NOT NULL,
  layout      TEXT,                -- template id or a custom pattern
  options     TEXT NOT NULL DEFAULT '{}',  -- JSON: region, credentials, per-type flags
  created_at  TEXT NOT NULL,
  archived_at TEXT
);
CREATE UNIQUE INDEX library_root ON library(root_path, media_type);

CREATE TABLE scan (
  id          INTEGER PRIMARY KEY,
  library_id  INTEGER NOT NULL REFERENCES library(id) ON DELETE CASCADE,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL,       -- scanning | enriching | done | cancelled | failed
  discovered  INTEGER NOT NULL DEFAULT 0,
  analysed    INTEGER NOT NULL DEFAULT 0,
  api_calls   INTEGER NOT NULL DEFAULT 0,
  api_errors  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX scan_library ON scan(library_id, started_at DESC);

CREATE TABLE item (
  id                INTEGER PRIMARY KEY,
  library_id        INTEGER NOT NULL REFERENCES library(id) ON DELETE CASCADE,
  scan_id           INTEGER NOT NULL REFERENCES scan(id) ON DELETE CASCADE,
  parent_item_id    INTEGER REFERENCES item(id) ON DELETE CASCADE,  -- season → show, track → album
  kind              TEXT NOT NULL,          -- 'folder' | 'file'
  rel_path          TEXT NOT NULL,          -- relative to library.root_path
  name              TEXT NOT NULL,          -- basename
  depth             INTEGER NOT NULL,
  classification    TEXT,
  external_id       TEXT,                   -- ASIN / TMDB id / MBID
  metadata          TEXT,                   -- JSON, provider-normalized
  match_score       REAL NOT NULL DEFAULT 0,
  confidence        REAL NOT NULL DEFAULT 0,
  proposed_rel_path TEXT,
  diff              TEXT,                   -- JSON
  structural        INTEGER NOT NULL DEFAULT 0,
  cosmetic          INTEGER NOT NULL DEFAULT 0,
  pending           INTEGER NOT NULL DEFAULT 1,
  approved          INTEGER NOT NULL DEFAULT 0,
  edited            INTEGER NOT NULL DEFAULT 0,
  lookup_error      TEXT,
  UNIQUE (scan_id, rel_path)
);
CREATE INDEX item_scan      ON item(scan_id);
CREATE INDEX item_pending   ON item(scan_id, pending);
CREATE INDEX item_approved  ON item(scan_id, approved);
CREATE INDEX item_external  ON item(library_id, external_id);
CREATE INDEX item_parent    ON item(parent_item_id);

CREATE TABLE issue (
  item_id  INTEGER NOT NULL REFERENCES item(id) ON DELETE CASCADE,
  code     TEXT NOT NULL,
  severity TEXT NOT NULL,           -- info | warning | error
  label    TEXT NOT NULL,
  PRIMARY KEY (item_id, code)
) WITHOUT ROWID;
CREATE INDEX issue_code ON issue(code);

CREATE TABLE skipped (
  id       INTEGER PRIMARY KEY,
  scan_id  INTEGER NOT NULL REFERENCES scan(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  reason   TEXT NOT NULL
);

CREATE TABLE metadata_cache (
  provider    TEXT NOT NULL,        -- audnexus | audible | tmdb | tvdb | musicbrainz
  key_type    TEXT NOT NULL,        -- 'id' | 'search'
  key         TEXT NOT NULL,
  payload     TEXT,                 -- JSON; NULL for a confirmed miss
  not_found   INTEGER NOT NULL DEFAULT 0,
  reason      TEXT,
  match_score REAL,
  fetched_at  TEXT NOT NULL,
  PRIMARY KEY (provider, key_type, key)
) WITHOUT ROWID;
CREATE INDEX metadata_cache_age ON metadata_cache(fetched_at);

-- Mirror of moves.log for the History screen. The log on disk stays authoritative.
CREATE TABLE move_batch (
  id         TEXT PRIMARY KEY,      -- existing batchId format
  library_id INTEGER REFERENCES library(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  reverses   TEXT
);

CREATE TABLE move (
  id         INTEGER PRIMARY KEY,
  batch_id   TEXT NOT NULL REFERENCES move_batch(id) ON DELETE CASCADE,
  from_rel   TEXT NOT NULL,
  to_rel     TEXT,
  kind       TEXT NOT NULL,         -- 'folder' | 'file'
  status     TEXT NOT NULL,         -- planned | moved | failed | skipped | undone
  reason     TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX move_batch_idx ON move(batch_id);
```

Two columns were added during Phase 1, both to keep behaviour identical rather than to add anything:

- `item.extra` (JSON) — the scan facts with no column of their own. Today that is `multiDisc` /
  `discCount` and `notInAuthorFolder`; every media type will have its own, so a generic column beats
  adding one per fact.
- `issue.ordinal` — `computeIssues` emits issues in a deliberate order (structural first, derived
  last) and the badges are rendered in that order. `PRIMARY KEY (item_id, code)` would have
  re-sorted them alphabetically on read.

Deferred to a later migration: an FTS5 `item_fts` table for search. Phase 2's `LIKE`-based query is
enough until a music library makes it slow.

---

## Appendix B — What carries over

From the earlier analysis, revisited against the current tree:

| | lines | modules |
|---|---|---|
| Already media-agnostic | ~870 | `atomic`, `paths`, `http`, `executor`, `history`, `store`, `index`, `ConfirmButton`, `FilterBar`, `HistoryView`, `ScanView`, `SummaryView` |
| Machinery generic, vocabulary specific | ~1,600 | `structure`, `match`, `preflight`, `LibraryView`, `BookCard`, `PathDiff`, `EditDrawer`, `ConfirmMoves` |
| Genuinely audiobook-only | ~1,550 | `audnexus`, `audible`, `asin`, `classifier`, `issues`, the scanner's audio rules, and the coupling concentrated in `ipc.js` |

`ipc.js` is 584 lines and is where the coupling actually lives. Phases 1, 2 and 4 each take a bite
out of it; expect it to end up a thin dispatcher over the repos and the registry.

---

## Appendix C — Open questions

Not blocking; worth answering before the phase that needs them.

1. ~~**Repo rename?**~~ **Answered:** rename everything locally now; leave the GitHub rename until
   the end. `homepage` and `repository` keep pointing at `abs-organizer` until Phase 10. *(Phase 0)*
2. **Display names per library** — the mock shows type names ("Music", "Movies"). Should two movie
   libraries be distinguishable ("Movies", "Kids Movies")? The schema supports it; the question is
   whether the add-library flow asks. *(Phase 3 — plan assumes yes, prefilled with the type name)*
3. **Plex vs Jellyfin** — one organizer with a layout preset each, or separate library kinds? *(Plan
   assumes one organizer, preset per library. Phase 5.)*
4. **TMDB key** — per library or one global key reused by Movies and TV? *(Plan assumes per library,
   which is more typing but keeps libraries self-contained. Easy to change.)*
5. **Retention** — how many past scans to keep per library. *(Plan assumes 3.)*
