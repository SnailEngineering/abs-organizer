# Snail Wrangler — implementation plan

Expanding `abs-organizer` from a single-purpose AudioBookshelf tool into **Snail Wrangler**, a
multi-library media organizer covering Audiobooks, Movies, TV shows and Music.

Everything below is a checklist. Phases are ordered so each one ships something that works and
leaves the test suite green — 147 when this was written, 574 by the end of Phase 9. Read the
**Decisions** and **Why a database** sections first — they are the load-bearing choices the rest of
the plan assumes.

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
- **Phase 4 — The media-type registry.** `src/main/media/index.js` is the seam: one directory per
  type, and the core requires nothing under any of them. Audiobooks is still the only
  implementation; movies, tv and music describe themselves and are refused by
  `mediaTypes.ready()`, which is the one place "that type cannot do this yet" is said. A type
  supplies `detectItem`, `classifyAll`, `identify`, `propose`, `computeIssues`, its `filters` (the
  SQL fragments from Phase 2), its path `roles`, and a parser and comparer for the item folder's own
  name. The scanner keeps the walk, the depth guard and the skip reporting; `structure.js` keeps the
  diff but no longer knows what a segment means; preflight asks the type whether a directory is
  itself an item, and refuses to run without an answer rather than defaulting the guard open.
  `book` became `item` through the core, the IPC channels and the renderer — `metadata:book` is
  `metadata:item`, `audnexus:search` is `metadata:search`, `BookCard` is `ItemCard` — and `PathDiff`
  renders whatever roles the type names. Nothing user-visible changed. Two deviations from the plan
  as written: `detectItem` takes one named-argument object so the scanner can lend it the `readDir`
  that swallows unreadable directories, and `capabilities.unit` is `capabilities.moves`, since
  `unit` was already the card's word for one item.

- **Phase 5 — Path templates.** `src/main/templates.js` is the layout engine: token substitution
  with zero-padding, optional groups that take their whole path segment with them when empty, and
  literal text inside a group that vanishes with its token. A media type declares its `tokens` and
  its `templates`; the type says only what one item is worth to each token, and the engine lays it
  out. `library.layout` holds either a preset id or a pattern of the user's own, resolved by
  `mediaTypes.patternFor` once per scan and handed to `propose` and `rebuild`. Library settings has
  a preset picker, a pattern box and a live preview against four real items spread across the newest
  scan (`itemsRepo.spread`). A layout is validated before it is stored, so one that cannot render
  never reaches the database. One deviation from the plan as written: the declared pattern is
  `{position:02 - }{title}`, not `{position:02} - {title}`. The separator has to belong to the
  number — a standalone book has no position, and the hardcoded builder dropped that `" - "` with
  it — which makes one rule ("literal text inside a group goes with its token") do the job ` [asin]`
  already needed, instead of two special cases. The audnexus proposal tests and
  `test/structure.test.js` pass untouched.

- **Phase 6 — Movies.** The first genuine second type. `src/main/media/movies/` holds a TMDB
  provider, a folder-name parser, classifications, issues, filters and three layout presets; the
  scanner, diff, preflight, executor, journal and undo took it unchanged. Two heuristics carry the
  parser: a four-digit number is a year only inside film history (1888 to a few years out), which is
  the only thing that tells "Blade Runner 2049" from "Inception 2010" without asking a provider; and
  a trailing `-CAPS` is a release group only with no year to split on, written in capitals, and with
  more than one word surviving it — "Alien - Covenant", "Spider-Man" and "X-MEN" all have the shape
  of "x264-SPARKS". The year does the work an author does for audiobooks: agreeing is a strong
  signal, one year out is a festival release rather than a disagreement, and further out halves the
  score, because an exact title with a wrong year is what a remake looks like.

  Three deviations from the plan as written, each because the code said so once it existed:

  - **`no_folder` is reported, not proposed.** A film loose in a flat library has no folder to move;
    giving it one means moving a *file*, which Phase 7 gates and movies does not declare. So the
    scanner gained `strayFiles` — asked of every folder it walks through, the library root included
    — and loose films are reported with a reason instead of becoming items with proposals that
    preflight would have to refuse. `no_folder` becomes a real classification in Phase 7.
  - **`wrong_title` is an issue, not a classification**, like `wrong_author` for audiobooks:
    classification answers from the name and depth alone, and anything metadata disagrees with is a
    layer above it.
  - **The layout presets write their punctuation inside the braces** — `{title}{ ({year})}` rather
    than `{title} ({year})` — so a film with no year gets no stranded "()". Every preset carries the
    edition too, because a library holding two cuts of one film would otherwise propose one folder
    for both and have preflight refuse the pair.

  Two blind spots in the shared diff surfaced only because a second type has a different shape, and
  both were fixed in the core rather than worked around: `location` (a move no path role accounts
  for — a movie has one role, so a film on a genre shelf compared as identical to one at the root)
  and `name` (a rename no parsed part accounts for — a parser reads past what it discards, so
  "Inception.2010.1080p.BluRay.x264-SPARKS" and "Inception (2010)" come apart into the same title
  and year). Both also caught cases audiobooks could never report: a book nested in an extra folder
  no role names, and a folder differing from its proposal only in spacing. Whether being renamed
  outright is structural is the type's call — release noise is what a film library needs tidying of,
  a book's reworded title is taste.

  Phase 4 claimed the review screen was type-driven; this is where the half that wasn't showed up.
  A type now also declares `card` (what fills the three slots, and what to show without a cover),
  `editFields` (the drawer's form, down to the shape of a valid value and which field another
  depends on), `searchWith`, `dupeFields` and `searchFields` — all field names, never values.
  Nothing changed for audiobooks. Verified by running it: the home card, the filter tabs, the item
  cards, the path diff and the edit drawer all render a movie library without a line of movie
  vocabulary in any of them.

- **Phase 7 — File-level operations.** The original safety invariant, deliberately and narrowly
  relaxed. `capabilities.renamesFiles` is enforced in two places: preflight refuses a file operation
  from a type that has not declared it, and `executor.moveFile` refuses it again — so a stale
  renderer, a future caller or a bug in the dispatch cannot get past both. Audiobooks never declares
  it; two tests pin that, one at preflight and one that walks a whole audiobook scan and shows it
  produces no file item even when the caller claims `kind: 'file'`.

  `src/shared/sidecars.mjs` is the naming rule for the files that travel with an item — a film's
  subtitles, `.nfo` and artwork. Shared with the renderer, so the review screen cannot promise a
  rename the executor will not perform, which is why it uses no `node:path` and takes the separator
  from the path it is given. The set moves as one operation and rolls back if any rename fails; undo
  reverses the group or none of it, keyed on a new `group` field in `moves.log` beside `kind`.
  Entries written before either read as `'folder'` and stand alone.

  Movies is the one type that declares it, for one purpose: `foldFlatFiles`, off by default and set
  per library. Off, a loose film is reported and left alone as in Phase 6; on, it becomes an item
  with `kind: 'file'`, classified `no_folder`, proposing `Title (Year)/Title (Year).mkv`. The review
  card shows every file the move touches, because approving is one decision about the film and it
  touches more than the path line says.

  Three things this turned up that were not on the checklist, all fixed:

  - **The executor acted on what the renderer sent**, while preflight checked what the scan
    recorded. The paths agreed — preflight enforces that — but the *kind* did not have to, so a
    caller could ask for a file operation by saying so and reach a different guard from the one that
    had just approved a folder move. Execution now takes the item from the record.
  - **A rename that only changed case was refused as a collision with itself.** On a
    case-insensitive volume both names exist and are one directory, so `brandon sanderson` →
    `Brandon Sanderson` failed — and fixing capitalisation is exactly what this tool is for. Fixed
    for folders as well as files.
  - **Undo never pruned the folder it emptied.** Harmless while everything was a folder move;
    filing a loose film creates a folder, and undoing that left an empty one behind for the next
    scan to report.

- **Phase 8 — TV shows.** Television inverts what the other types assume: an episode is a *file*,
  and the show and season folders above it are containers whose names the episode's own move
  corrects. So no folder is ever an item, `capabilities.moves` is `'file'`, and this is the second
  type to declare `renamesFiles` — which is why Phase 7 came first. `tv/episode.js` reads S01E01,
  the older 1x01, two or three episodes in one file, specials in season zero, anime numbered
  straight through, and daily shows numbered by date; absolute numbering is counted into a season
  through the provider's season list, and a date is matched against air dates. TMDB TV sits behind
  its own cache namespace — "Fargo" is both a film and a show — reusing the movie library's key. A
  show resolves once per folder name and a season's episode list once per season, so two hundred
  episodes of one series cost two requests.

  Specials and multi-episode files are `neverBulk` on the media type: approvable one at a time,
  never swept up by a bulk action, and excluded from the counts too so "Select safe fixes (5)" never
  turns out to mean three.

  One deviation from the plan as written: **`parent_item_id` is not used.** The three-level
  hierarchy is expressed by the path roles the diff already had — show / season / episode, the same
  mechanism as author / series / book — and an episode's move carries its show and season folders
  with it, the old ones pruned when they empty. Show and season rows would have been items that
  never move, and nothing needed them: the review screen is a flat list of episodes, exactly as the
  mock draws it. The column stays for Music, where an album genuinely is a move unit with tracks
  under it.

  Two things this turned up, both fixed in the core:

  - **A parsed name could overwrite a path role of the same name.** Television is the first type
    whose parser and roles share vocabulary — a `show` and a `season` in the file name, and folders
    of those names above it — and `describeLocation` flattened both into one object. A library where
    every show folder needed renaming reported none of them. The two halves are now compared
    separately and still flattened for the issue rules, and a conformance test pins that no type's
    reported components collide with its role ids.
  - **A review card with an empty title rendered a blank line** rather than falling back to the
    item's own name.

  The release-noise rules and the video-file rules are now shared with movies (`media/release-noise.js`,
  `media/video.js`): a film and an episode arrive damaged the same way and meet the same extras
  folders, and two copies would drift. The scanner hook `strayFiles` became `filesIn`, since for
  television it is not strays but the entire library.






- **Phase 9 — Music.** The last type, and the one that inverts what the other three are built on.
  An audiobook folder's name is the only signal there is; a track carries its artist, album, number
  and title *inside the file*, written once by whatever ripped the disc and untouched by the twenty
  years of copying between drives that mangled the path. So the tags are read during the scan and
  MusicBrainz is asked only about what they leave unsaid — which is also the only way a library of
  eighteen thousand tracks ever finishes, since one request a second would be five hours.
  `music-metadata` is ESM-only and this process is CommonJS, so it arrives through a dynamic
  import, resolved once. Six edge cases are classifications of their own: Various Artists,
  compilations, multi-disc sets, box sets, live albums and remasters — each an *album*-level
  question wearing a track's clothes, which is why tracks are grouped by the folder they share
  before any of them is labelled.

  Three deviations from the plan as written:

  - **The track is the item, not the album folder.** The plan predates Phase 8, which showed that
    this app expresses a hierarchy by letting the leaf's move correct the containers above it. The
    plan's own template is a *track* path, and its performance target is 18,000 **items** — which
    is tracks, not the 1,200 albums they sit in. So a track is a file, exactly as an episode is;
    the artist and album folders are corrected by each track's own move and the emptied ones
    pruned. `parent_item_id` therefore stays unused, as it has since Phase 8.
  - **A multi-disc set's disc folder is not a path role.** Both media servers read "2-04" from one
    album folder, so the disc travels in the file name and the disc folder is flattened away by the
    move. Three roles, not four.
  - **The declared pattern is `{{disc}-}{track:02}{ - {title}}`**, not `{disc?}{track:02} - {title}`.
    `{disc?}` drops its whole *segment* when empty, and here the segment is the filename — a
    single-disc album would have proposed no name at all. Writing the punctuation inside the braces
    is the same rule `{position:02 - }` needed in Phase 5, and it also stops a track nothing knows
    the name of being called "03 - ".

  Two things this turned up in the core, both fixed there:

  - **An item rebuilt from its row lost what the scan worked out.** `toItem` read a type's fields
    off the name and would not let `extra` overwrite any of them, so an episode called `03.mkv` —
    whose season comes from the `Season 02` folder holding it — came back with no season and no
    episode number, and the edit drawer re-proposed it into a season it had never been in. `extra`
    now fills in what the name left unsaid; the core's own fields stay untouchable either way,
    because `kind` decides which preflight guard applies.
  - **The diff stored both sides of its own comparison.** The issue rules read `current` and
    `proposed` once, in the same breath as the diff is made, and nothing ever reads them back —
    but they were being written to the database, each holding its contents twice. On an
    18,000-track library that was 14.1 MB of the largest column in the schema.

  Measured on a generated 18,000-track library, 900 albums under 300 artists, all fully tagged:
  scan 2.1 s, enrichment 0.5 s, counts 32 ms, page 1–3 ms, duplicates 75 ms, search 44 ms, home
  card 3 ms. Nothing needed making faster. What needed fixing was the size on disk — 43.3 MB for
  one scan, and a library keeps three — which the two changes above brought to 25.0 MB.
- **Partial scan — drop a folder to rescan it.** Not a planned phase; it came from wanting new
  arrivals picked up without walking the whole library. A folder dragged onto the review screen
  goes to `library:scan-folder`, and the renderer reads its path with `webUtils.getPathForFile`.
  What the rest of the app depends on:
  - **The scope is the top-level folder the drop is in**, never anything narrower. That is the
    unit a type's cross-item reasoning stays inside, so one disc of an album is never classified
    as the whole album.
  - **The result is still a whole scan.** Items outside the scope are copied from the latest scan
    with their proposals, approvals and hand edits, and so are their skipped entries. Filters,
    counts, duplicate groups and preflight still read one scan.
  - **Classification still runs over the whole library**, because a duplicate is a fact about two
    folders. An item outside the scope whose verdict changes, or that the last scan never finished,
    is proposed again. `classifiesLocally` opts a type out of this, and only music declares it.
  - **A bad drop is refused before running lookups are stopped:** outside the library, the root
    itself, a hidden folder, a loose file, or a library that has never had a full scan.
  - Covered by the ipc and scanner tests. A real drag in the running app has not been tried yet.

---

## Phase 10 — Ship

- [x] **App icon.** `design-sprint/app-icon-maybe.png` was the chosen direction — a snail shell
      spiral fused with a stack of folder tabs, in the app's purple/magenta on deep purple. Four
      alternates sit in `design-sprint/icon-options/`. `build/make-icon.sh` regenerates the icon
      from that source; the constants in it were measured off the art and are the reason it is a
      script rather than a one-liner:
  - [x] The source was **1254×1254 RGB with no alpha channel**, its rounded square baked against
        black and its own edges soft over ~25px, so the shape is rebuilt rather than reused. The
        tile's black corners and soft rim are replaced with a synthesized gradient matching the
        tile's own background (`srgb(22,2,76)` → `srgb(17,1,58)`), feathered so the seam lands on
        near-flat dark purple and does not show. Cropping into the art instead was tried and
        rejected: it cut the artwork's margins from 8.5% to 2%
  - [x] The body is inset to Apple's grid — 824×824 centred on a 1024 canvas — and shaped with a
        **continuous-curve squircle**, not a circular round-rect, at Apple's 185.4 radius and 0.6
        corner smoothing. A subtle drop shadow matches what Apple's own icons carry
  - [x] `build/icon.png` exported at 1024×1024, 8-bit with alpha. Verified end to end: a `--dir`
        mac build generates `icon.icns` at 1024 with its alpha intact
  - [x] The spiral is now the in-app brand mark (`src/renderer/components/BrandMark.jsx`),
        replacing the inline SVG snail lifted from `design-sprint/home-screen.js`. It is one
        stroke — five chained half-circles of growing radius — so it holds together down to 16px
        and in a single colour. The folder tabs were tried alongside it and dropped; at 26px they
        read as motion lines, not folders
- [x] **Rename the GitHub repo** `abs-organizer` → `snail-wrangler` (deferred here from Phase 0),
      then update `homepage`, `repository` and the `User-Agent` URL in `src/main/http.js`, and
      `git remote set-url origin` locally. The `abs-organizer` references that remain are the
      *userData* ones — `LEGACY_DIR_NAMES` in `user-data-migration.js` and its tests — and they name
      a directory on disk that is still called that. They must not be renamed with the repo
- [ ] DMG background for the new name
- [x] README rewrite: what it does, the four types, the safety model, how undo works
- [x] First-run experience: no libraries, clear next step — the empty-state copy and the add-folder
      placeholder both still said "audiobooks" after Movies/TV/Music shipped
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
enough until a music library makes it slow — and Phase 9 measured it at 44 ms over 18,000 tracks,
so that is still not the case.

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

1. **TMDB key** — per library or one global key reused by Movies and TV? *(Plan assumes per library,
   which is more typing but keeps libraries self-contained. Phase 3 built it that way — the key is a
   field on the movie and TV types, stored in `library.options`. Revisit if the typing grates.)*

Answered questions are removed as their phase reaches them and the answer goes wherever it is acted
on. So far: the repo rename moved to Phase 10, scan retention is three per library, the add-library flow
asks for a display name prefilled with the media type's, and Plex vs Jellyfin is one organizer with a
preset per library — Phase 5 made presets data on the media type, so a second convention is a row in
`templates`, not a second kind of library.
