# Snail Wrangler

A cross-platform Electron + Node.js tool for tidying self-hosted media libraries on a NAS. It scans
a library, fetches metadata from the relevant provider, and shows every proposed folder move — cover
art, current path, proposed path — before anything is touched on disk.

Formerly `abs-organizer`, which did this for AudioBookshelf libraries only. All four media types
ship today, built on the same machinery.

`TODO.md` is the plan of record for that build-out. Read it before starting work; it is sequenced
deliberately and the phase order carries real dependencies.

## Stack

- **Electron 44 + Node.js** — cross-platform desktop app (Mac/Windows/Linux). Electron 44 ships
  Node 24.23.0, which has `node:sqlite` with FTS5 and json1 built in — no native modules, so
  `git clone && npm install && npm start` is all it takes
- **Frontend**: React (in the renderer process)
- **Tags**: `music-metadata` (pure JS, ESM-only — the CJS main process pulls it in with a dynamic
  `import()`), so clone-and-run stays true
- **File ops**: Node `fs` — folder moves, plus file renames for the types that declare the capability
- **Package manager**: npm
- **Entry point**: `npm start`
- **Tests**: `npm test` (`node --test`)

## Media types

| Type | Provider | Status |
|---|---|---|
| Audiobooks | [Audnexus](https://api.audnex.us) (the API AudioBookshelf uses internally) | shipping |
| Movies | TMDB | shipping (renames a film loose in a flat library) |
| TV | TMDB TV (its own cache namespace) | shipping (episodes are files) |
| Music | file tags first, then MusicBrainz | shipping (tracks are files) |

Each type owns its own folder-name parsing, provider client, classifications and layout templates.
The scanner, diff, preflight, executor, move journal and undo are shared and media-agnostic.

The shared diff compares a path by the roles a type declares, plus two components the core owns for
what those roles leave unsaid. A type's **role ids and its name components must not collide** —
television reads a `show` and a `season` out of a file name and has folders of those names above it,
and flattening the two would silently lose the folder comparison. `describeLocation` keeps them
apart for comparing and merged for reading; a conformance test pins the rest — and both exist because a movie has one role where an audiobook has
three:

- **`location`** — it is somewhere else and no path role explains it. A film on a genre shelf would
  otherwise compare as identical to the same film at the library root.
- **`name`** — the folder is called something else and no parsed part of the name explains it. A
  parser reads past exactly what it discards, so `Inception.2010.1080p.BluRay.x264-SPARKS` and
  `Inception (2010)` come apart into the same title and year.

Each is suppressed when a role or a parsed part already accounts for it, so nothing is reported
twice. Whether `name` is structural is the type's call: release noise is what a film library needs
tidying of, while a book's reworded title is a matter of taste.

`src/main/media/` is the registry — one directory per type, and the core requires nothing under any
of them. A type has two halves:

- **What it is:** name, icon, the noun for one item, its provider, the settings it needs from the
  user, its path `roles` (audiobooks are author / series / book), and `status` —
  `ready` | `beta` | `coming-soon`. Every type has this, including the three with no implementation
  behind them, which is what makes them render as "coming soon" rather than being special-cased.
- **What it does:** `detectItem`, `classifyAll`, `identify`, `propose`, `computeIssues`, its
  `filters` (SQL fragments over the `item` table), its layout `templates` and `tokens`, and a parser
  and comparer for the item folder's own name. Only a `ready` type has these. `mediaTypes.ready(id)`
  is the single place the app says "that type cannot do this yet".
- **What the review screen shows:** `card` (which metadata fills the title, the pill and the byline,
  and what to draw without a cover), `editFields` (the edit drawer's form, including the shape of a
  valid value and which field another depends on), `searchWith`, `dupeFields` (what identifies one
  item when no provider id is known) and `searchFields`. All of it names fields, never values, which
  is why the same card renders a book and a film.

Adding a media type means adding a directory and one line in `media/index.js`.

## Layout templates

Where an item ends up is a pattern, not code. `src/main/templates.js` renders one into path
segments; the media type supplies the tokens and what one item is worth to each:

```
{author}/{series?}/{position:02 - }{title}{ [asin]}
```

- `/` is a folder boundary — one segment per path role
- `{token:02}` zero-pads a whole number; a decimal position is written as it is
- `{token?}` drops its **whole segment** when the value is empty, which is why a standalone book
  gets no empty series folder
- Literal text **inside** the braces belongs to the token and vanishes with it — ` [asin]` leaves
  nothing behind for a book with no ASIN. The same characters written outside the braces are
  literal and stay, so `{title} ({position})` really does produce `Warbreaker ()`. The live preview
  in library settings exists so that is seen before it is saved
- Values are sanitized twice: once on their own, and again once the segment is assembled. A
  separator arriving through a hand-typed ASIN can never become a directory boundary
- A segment with nothing optional in it that still renders empty is **refused**, not dropped:
  dropping it would file the item a level up. The scan reports it as `layout_unfillable`, and
  `validate` refuses a `?` in the last segment, which is the item itself

A media type declares `templates` (presets) and `tokens` (what a pattern may use, with the fallback
for an empty value). `library.layout` holds a preset id or a pattern of the user's own;
`mediaTypes.patternFor` resolves it, and a pattern is validated before it is stored, so one that
cannot render never reaches the database. Adding a Plex or Jellyfin convention is a row in
`templates`, not a new kind of library.

## Audiobooks: target directory structure

```
Author First Last/
  Series Name/          ← omit if standalone book
    ## - Book Title [AudibleASIN]/
  Standalone Title [AudibleASIN]/
```

Examples:
```
Brandon Sanderson/
  The Stormlight Archive/
    1 - The Way of Kings [B003P2WO5E]/
    2 - Words of Radiance [B00IWLBIWG]/
  Warbreaker [B003EZYDBO]/

Rachel Aaron/
  Heartstrikers/
    01 - Nice Dragons Finish Last [B00OINDP7O]/
```

Rules:
- **Author**: first-listed author from Audnexus, `First Last` format
- **Series folder**: only created if the book is part of a series
- **Book folder name**: `## - Title [ASIN]` — zero-padded number from Audnexus series position; ASIN appended if known
- **Multi-author books**: use first author for folder path; all authors stored in metadata
- **Standalone books**: go directly under author folder with `[ASIN]` suffix

## Library location

The user's libraries live on a NAS mounted under `/Volumes`. Every configured library root is
real data, not a fixture — never point an execute, undo or destructive filesystem operation at
one, and build scan and move fixtures in a temp directory instead. Library roots are configurable
per library in app settings; the real volume and paths are deliberately not written down here, so
do not add them back.

## Known problem patterns to detect and fix (audiobooks)

### 1. `_ep6` / `_ep7` folders
Old Audible exports — CamelCase run-together title with `_ep#` suffix. No author subfolder.
```
StarTrekTheEugenicsWarsTheRiseandFallofKhanNoonienSinghVolume2_ep6
```
**Fix**: strip `_ep#` suffix, split CamelCase into words, fuzzy-search Audnexus by title, present match for user confirmation.

### 2. Flat `/Books/` folder
Books dumped without an author subfolder. Most have Audible ASINs in their folder name `[BXXXXXXXXX]`.
```
/Books/Galaxy in Flames [B076B516QM]
/Books/Know No Fear [B076B2VQQH]
```
**Fix**: look up each ASIN via Audnexus, get author + series + position, propose proper path.

### 3. Duplicate entries
Same book appears in multiple places (e.g. once at author root with ASIN, again inside a series subfolder without number prefix).
**Fix**: detect duplicates by ASIN or normalized title+author, flag for user to choose which copy to keep.

### 4. Missing series numbers
Book is in a series folder but has no `## -` prefix.
```
Will Wight/Cradle/Bloodline
Katherine Arden/Winternight Trilogy/The Bear and the Nightingale
```
**Fix**: look up via Audnexus, get series position, propose rename of the folder.

### 5. Lowercase / run-together anomalies
```
theemporersblades
FreetheDarknessKingsDarkTidingsBook1
```
**Fix**: same CamelCase split + fuzzy search pipeline as `_ep6` books.

### 6. Books at author root that belong in a series
```
Brent Weeks/Shadow's Edge [B002V8DLIM]   ← should be in Night Angel series
```
**Fix**: Audnexus lookup reveals series membership; propose moving into series subfolder.

## Movies: target directory structure

```
Movie Title (Year)/
Movie Title (Year) {edition-Director's Cut}/
Movie Title (Year) {imdb-tt1234567}/      ← the id preset
```

Films sit directly under the library root — one path role, which is why a film on a genre shelf is
reported as a move the roles cannot name. Rules:

- **Year**: from TMDB's release date. It is what a media server matches on, so a folder without one
  is structurally ambiguous — three films are called "The Mummy"
- **Edition**: the *folder's*, not the provider's. TMDB holds one record per film and a library may
  hold two cuts of it; without the edition in the name both propose the same destination
- **Extras** (`Featurettes`, `Behind The Scenes`, `Deleted Scenes`, …), samples and trailers are not
  films. A ripped disc (`VIDEO_TS`, `BDMV`) has no video file of its own and the folder above it is
  the film
- **Loose files** are reported and left alone unless the library turns on `foldFlatFiles` (see
  File operations): giving a flat film a folder means moving a file. The scanner asks each type's
  `filesIn` hook which loose files in a folder are items

## TMDB API

Base URL: `https://api.themoviedb.org/3`, key in the query string, per library.

- `GET /search/movie?query={title}&primary_release_year={year}` — a year-qualified search that finds
  nothing is retried without the year: the year in a folder name is often the thing that is wrong
- `GET /movie/{id}?append_to_response=credits` — the IMDb id and the director, which a search result
  does not carry. Cached under the id, so later scans pay for it once

## Audnexus API

Base URL: `https://api.audnex.us`

Key endpoints:
- `GET /books/{asin}` — full book detail (title, authors, series, series position, cover image URL)
- `GET /books?title={title}&author={author}` — search by title/author

No API key required. Rate-limit politely (1 req/s is fine).

## App workflow

0. **Home** — the app opens on a card per library: media-type icon, name, root path, a status pill
   (`never scanned` · `scanning` · `needs attention` · `clean` · `not configured` · `coming soon`)
   and four metrics. Adding one is: pick a media type, pick its root, name it, fill in whatever the
   type declares it needs
1. **Scan** — walk the library root, build a tree of item-level folders. A folder dropped onto the
   review screen is a **partial scan** (`library:scan-folder`): only the top-level folder it is in
   is walked — the artist, author, show or film, since that is the unit a type's cross-item
   reasoning stays inside — and every other item is copied from the latest scan unchanged, so the
   result is still a whole scan. Classification still runs over the whole library, because a
   duplicate is a fact about two folders; a type whose classification never looks past one
   top-level folder declares `classifiesLocally` (music, so the rest of the library's tags are not
   read again)
2. **Classify** — tag each item from its folder name and depth alone. Audiobook classifications are
   `clean`, `needs_number`, `flat_books`, `ep_export`, `duplicate`, `anomaly`. Issues are a separate,
   richer layer computed once metadata is in hand (`root_level_series_book`, `wrong_author`,
   `missing_asin`, `deep_nesting`, …) and are what the filter bar is built on
3. **Fetch metadata** — query the type's provider (id lookup where an id is embedded in the name,
   title search otherwise), through the shared cache
4. **Review UI** — a list of proposed changes: current path → new path, with cover art, metadata and
   a confidence score. The filter tabs, the path roles, the layout presets and the words for what a
   move fixes all come from the media type over IPC, so the review screen renders a TV library
   without being changed
5. **Approve / edit / skip** — user acts on each proposal; bulk-approve by filter
6. **Execute** — move in a single pass, writing a `moves.log` journal alongside the library
7. **Summary** — what moved, what was skipped, what failed

## Key constraints

- **Never rename or touch files inside a book folder** — ABS uses content hashes to re-identify
  moved folders, so renaming internal files breaks re-identification. This is now a per-type
  permission rather than a global rule: `capabilities.renamesFiles`, enforced in **two** places —
  preflight refuses a file operation from a type that has not declared it, and the executor refuses
  it again, so no path in can get past both. **Audiobooks will never declare it**, and two tests
  pin that: one at preflight, one that walks a whole audiobook scan and shows it produces no file
  item even when the caller claims otherwise. Movies declares it for one purpose only (below); TV
  and Music declare it because their items *are* files
- **Dry run first** — always show the full proposed change list before any fs operation
- **Removing a library never touches disk** — it forgets the library and its scans. `moves.log`
  stays next to the library, so past moves survive the removal and can still be undone
- **Moves log** — `moves.log` (JSON, appended per batch) is written next to each library after every
  run, so moves can be undone even if the app's own database is lost. The log stays authoritative
- **NAS access** — assumes the library path is locally mounted; no SFTP layer
- **Theme** — `system` | `light` | `dark`, in global settings. `system` is stored as `system`, so
  the app keeps following the OS. `src/shared/theme.mjs` is the one place the two background
  colours live, because the main process has to hand one to the `BrowserWindow` before there is a
  renderer to ask

## TV: target directory structure

```
Show Name/
  Season 01/
    Show Name - S01E01 - Episode Title.mkv
    Show Name - S01E02-E03 - Two Parter.mkv    ← one file, two episodes
  Season 00/                                    ← specials
```

An **episode is a file**, not a folder — the one place this app's shape differs most from the
others. The show and season folders are path roles, and an episode's own move corrects them: moving
every episode of `Last of Us/season 01/` into `The Last of Us/Season 01/` renames both folders as a
side effect, and the executor prunes the emptied ones. Rules:

- **The show comes from the folder, not the file.** A scene release abbreviates it to
  `Star.Trek.SNW` where the folder spells it out
- **The season comes from the file's name where it has one, the folder otherwise** — `03.mkv` in
  `Season 02` is placed, and `S03E01.mkv` in `Season 02` is believed over its folder
- **Anything that cannot be placed is reported, never guessed.** An episode filed as the wrong
  episode is worse than one left alone
- **`neverBulk`** — specials and multi-episode files are approvable one at a time and never swept
  up by a bulk action. A file holding two episodes cannot be renamed for one without losing the
  other
- **`parent_item_id` is unused.** The hierarchy is the path roles; show and season rows would be
  items that never move

## Music: target directory structure

```
Album Artist/
  1969 - Album Name/
    01 - Track Title.flac
    2-04 - Track Title.flac            ← a record with more than one disc
  Various Artists/
    1997 - Compilation [Deluxe]/
```

A **track is a file**, as an episode is. The artist and album folders are path roles and a track's
own move corrects them; the executor prunes the ones it empties. A multi-disc set's `CD2` folder is
deliberately *not* a role — both media servers read "2-04" out of one album folder, so the disc
travels in the file name and the disc folder is flattened away by the move.

What makes this type different from every other one here is **where the truth lives**. An audiobook
folder's name is the only signal there is. A track carries its artist, album, number and title
inside the file, written there once by whatever ripped the disc and untouched by the twenty years of
copying between drives that mangled the path. So:

- **Tags first, the provider second.** A track that knows its album, its artist, its number and its
  title needs nothing from anybody — and that is the only reason a library of eighteen thousand
  tracks ever finishes, since one request a second would be five hours
- **Tags are read during the scan**, not after it. `classifyAll` is awaited and reports progress for
  exactly this reason; eight reads are in flight at a time (`src/main/pool.js`). That has nothing
  to do with a provider's rate limit, which each provider client sets for itself and which is
  properly one request at a time
- **Classification is an album-level question wearing a track's clothes.** Whether a record is a
  compilation, a box set or a live album is invisible in one track and obvious in twenty of them
  agreeing or disagreeing about who they are by, so tracks are grouped by the folder they share
  before any of them is labelled. That grouping is also what makes one lookup do for a whole record
- **Nothing is guessed that would file a track as another track.** A number is believed wherever
  there is one; a title is only used to find a track when nothing numbered it at all, and then only
  against a record already identified
- **`neverBulk`** — `untagged` and `box_set`. An untagged track is placed from its path alone, and a
  box set's disc folders are a shape somebody chose on purpose

Classifications: `clean`, `unnumbered`, `no_album_folder`, `untagged`, `box_set`, `multi_disc`,
`various_artists`, `live`, `remaster`.

## MusicBrainz API

Base URL: `https://musicbrainz.org/ws/2`, no key — but a **contactable `User-Agent` is required by
their policy** and `src/main/http.js` sends one. Rate-limited to one request a second; exceeding it
gets a client blocked.

- `GET /release/?query=release:"…" AND artist:"…"&fmt=json` — the search. The query is Lucene, so a
  quote inside an album name is escaped before it can end a term and turn the rest into syntax
- `GET /release/{mbid}?inc=recordings+artist-credits+release-groups` — the track list, which a
  search result does not carry. Resolved once per record and cached, so a hundred-track box set is
  one search and one lookup rather than two hundred of either
- A MusicBrainz release id written into the file by Picard skips the search entirely
- Cover art comes from `https://coverartarchive.org/release/{mbid}/front-250`, which is derivable
  from the id and costs no request

## File operations

Whether an item is a folder or a file is the media type's answer. An audiobook and a film are
folders; an episode and a track are files, and moving one renames it.

- **Opt-in per library.** `foldFlatFiles` on a movie library is off by default. Off, a loose film is
  reported in the scan's skipped list and left alone; on, it becomes an item with `kind: 'file'`,
  classified `no_folder`, proposing `Title (Year)/Title (Year).mkv`
- **Sidecars move as one operation.** A film's subtitles, `.nfo`, artwork and chapter files share
  its name and are renamed with it. `src/shared/sidecars.mjs` holds that rule — shared with the
  renderer, so the review screen cannot promise a rename the executor will not perform. If any
  rename in the set fails, the ones that landed are put back: a film renamed without its subtitles
  is worse than one left alone, because the server matched them by name
- **Preflight checks a file move** for the type's permission, the source still being a file, the
  extension surviving, every destination in the set being free, and no rename across a filesystem
  boundary (`rename(2)` cannot). It deliberately does *not* apply the "would nest inside another
  item" rule that folders get — for a file, landing inside the item folder is the point
- **The executor acts on the record, not the request.** What gets moved is the item as the scan
  stored it; preflight already refuses anything not in the scan. Otherwise a caller could ask for a
  file operation by saying `kind: 'file'` and reach a different guard from the one that approved it
- **`moves.log` entries carry `kind` and `group`.** `group` ties one item's several renames
  together so undo reverses the set or none of it. Entries written before any of this have no
  `kind` and read as `'folder'`, which is what all of them were

## Storage

Vocabulary: the core says **item** throughout — `session.toItem`, `ItemCard`, `metadata:item`.
Audiobook words (book, author, series, ASIN) live inside `media/audiobooks/`.

One SQLite database, `snail-wrangler.db`, in `app.getPath('userData')`, opened once in the main
process. The renderer never sees it and talks over IPC. `src/main/db/index.js` is the only place
`node:sqlite` is spoken to directly; `db/migrations/` holds the schema, versioned with
`PRAGMA user_version`; `db/repo/*` is one module per table group.

A stored `diff` holds its flags and **not** both sides of its own comparison. `diffLocation` hands
back `current` and `proposed` in full because the issue rules read them to word an issue ("No year
in the folder name" rather than "Wrong year"); that happens once, as the diff is made, and nothing
reads them back — the review screen renders from the two paths and a rebuild makes a fresh diff.
Kept, they were the largest thing in the database: 14 MB on an 18,000-track library. `storedDiff`
in `src/main/structure.js` is where that is decided, for every type at once.

Paths are stored relative to `library.root_path`, so remounting the NAS elsewhere does not
invalidate a scan. `src/main/session.js` answers "which library, which scan" and translates a row
into the object shape the renderer works in.

The renderer never holds a library. It asks for a page (`items:page`), the filter counts
(`items:counts`) and the duplicate groups (`items:duplicates`), and bulk selection is one statement
(`items:approve-matching`). The filters live in `src/main/filters.js` as SQL fragments — the same
fragment answers a tab's count and its list, so the two cannot disagree. Every handler that touches
library state takes a library id; global settings (the theme) live in `app_setting` and
per-library settings in `library.options` — which fields those are is declared by the media type,
so the Audible region and a TMDB key are rendered by the same component and neither the add flow
nor the settings screen knows what an audiobook library wants.

A field the type marks `credential` is sealed with `safeStorage` on the way into the database
(`src/main/secrets.js`; stored as given where no keychain exists) and **never sent to the
renderer**. Every library that crosses IPC goes through `session.forRenderer`, which replaces the
credentials with `credentialsSet`, and a blank credential in a settings save means "keep it".

The home screen's cards come from `librariesRepo.overview` — one query per library for the newest
scan, its item count and how many of those items have at least one issue. Whether a scan is
*running* is not in that query: it lives in the main process's enrichment map, because a crash
mid-scan would otherwise leave a row saying `enriching` for good.

`moves.log` is a plain append-only file next to each library and stays the authoritative, portable
undo record: it survives losing the database, or the app. The `move` / `move_batch` tables mirror it
for the History screen.

Two one-time migrations run at startup, both copy-only: `user-data-migration.js` brings an
`abs-organizer` install's files into the renamed userData directory, and `db/import-json.js` folds
`settings.json`, `session.json` and `metadata-cache.json` into the database and renames them
`*.migrated`.

Renaming the app orphaned the old `abs-organizer` userData directory, so `user-data-migration.js`
copies an old install's `settings.json`, `session.json` and `metadata-cache.json` across on first
launch. It copies; it never moves or deletes.

## Repo

https://github.com/SnailEngineering/snail-wrangler
License: MIT
