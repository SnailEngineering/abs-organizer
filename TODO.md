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

## Shipped

Completed phases are removed from this file as they land — `git log` is the record. What each one
left behind that the rest of the plan depends on is noted here or in the appendices.

- **Phase 0 — Rename and re-platform.** Electron 33 → 44 (Node 24.18.1, `node:sqlite` with FTS5 and
  json1). Everything is Snail Wrangler except the GitHub repo, which is a Phase 10 job. An
  `abs-organizer` install's userData is copied across on first launch by
  `src/main/user-data-migration.js`, guarded by a marker *file* — that copy has to happen before the
  database is opened, so its marker cannot live inside it.
- **Phase 1 — SQLite foundation.** All state in `snail-wrangler.db`. `src/main/db/` holds the
  wrapper, the migrations and one repo per table group; `src/main/db/import-json.js` folds an
  existing install's three JSON files in once, guarded by an `app_setting` marker written in the
  same transaction as the rows. `src/main/session.js` composes the legacy session object the
  renderer still expects — Phase 2 replaced that with paged queries; the module remains as the
  library/scan lookup and the row-to-book translation. Verified against the real install: 1,097
  items, every field identical to the original `session.json`.
- **Phase 2 — Multi-library data model.** Every handler takes a library id; scans, roots and regions
  are per library. The review screen reads a page at a time: `items:page`, `items:counts`,
  `items:action-counts`, `items:duplicates`, and bulk approve as `items:approve-matching`. The
  filters are SQL fragments in `src/main/filters.js` — **one fragment per filter, used for both the
  tab count and the list**, so the two cannot disagree; `test/filters.test.js` holds the old JS
  predicates and asserts the SQL still matches them. A selection survives a rescan (matched on
  `rel_path`, still re-checked by preflight), and each library keeps its newest three scans.
  Measured on the real 1,097-book library: counts 10 ms, page 5 ms, duplicates 14 ms, search 6 ms.
- **Phase 3 — The home screen.** The app opens on a list of library cards, not on one hardcoded
  path. `src/main/media/types.js` is the presentational half of Phase 4's registry — label, icon,
  vocabulary, provider, the settings each type declares, and `status`, which is what makes Movies,
  TV and Music render as "coming soon" rather than being hardcoded out of the list. A card's
  numbers are one query (`librariesRepo.overview`); whether a scan is in flight is asked of the
  main process instead, since a crash leaves the row saying `enriching` forever. `LibraryConfig` is
  gone: the Audible region is a field the audiobook type declares, rendered by the same component
  that will render a TMDB key, and the cache stats live in per-library settings. `test/ipc.test.js`
  stubs Electron and walks add → scan → approve → execute over a temp fixture with a seeded cache.
  Measured on the real library: 1,097 books, 863 needing attention, one card in 10.6 ms.

---

## Phase 4 — The media-type registry

*The refactor. Audiobooks stays the only implementation; the seam is what's being built.*

- [ ] `src/main/media/index.js` — registry keyed by media type id. Phase 3 left
      `src/main/media/types.js` holding the descriptive half of every entry (`id`, `label`, `kind`,
      `service`, `status`, `unit`, `icon`, `provider`, `settings`, and the card's `metric`); this
      phase adds the behaviour below and folds the two together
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
  },
  settings: [{ id, label, type, credential }],  // Phase 3: what the add flow and
                                        // settings screen render; a `credential`
                                        // field missing is the `not configured` state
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

`ipc.js` is where the coupling actually lives. Phases 1 and 2 have each taken a bite out of it —
storage and queries are behind the repos now — but it is still the file that knows the audiobook
pipeline by name. Phase 4 is what turns it into a dispatcher over the registry.

---

## Appendix C — Open questions

Not blocking; worth answering before the phase that needs them.

1. **Plex vs Jellyfin** — one organizer with a layout preset each, or separate library kinds? *(Plan
   assumes one organizer, preset per library. Phase 5.)*
2. **TMDB key** — per library or one global key reused by Movies and TV? *(Plan assumes per library,
   which is more typing but keeps libraries self-contained. Phase 3 built it that way — the key is a
   field on the movie and TV types, stored in `library.options`. Revisit if the typing grates.)*

Answered questions are removed as their phase reaches them and the answer goes wherever it is acted
on. So far: the repo rename moved to Phase 10, scan retention is three per library, and the add-library
flow asks for a display name, prefilled with the media type's.
