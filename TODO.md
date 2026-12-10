# Snail Wrangler — plan of record

Expanding `abs-organizer` from a single-purpose AudioBookshelf tool into **Snail Wrangler**, a
multi-library media organizer covering Audiobooks, Movies, TV shows and Music.

Phases 0–9 and the drag-a-folder partial scan have shipped, and their write-ups have been taken out
of this file; `git log` is the record of how each one landed. What is left is the pre-release review
below and Phase 10. The suite stands at 584 tests, all passing, and every item here should leave it
green. Read **Decisions** and **Things that are easy to break** first: they are the load-bearing
choices and the facts a change is most likely to undo without noticing.

---

## Decisions locked in

| Question | Decision | Consequence |
|---|---|---|
| Name | **Snail Wrangler** | `package.json` name/productName/appId, CLAUDE.md, README, userData dir migration |
| Tagline | "A calmer home lab starts here" (from the mock) | Home screen copy |
| Storage | **SQLite** via Node's built-in `node:sqlite` | Requires Electron ≥ 40; no native modules |
| Electron | **33 → 44** (44.12, Node 24.23.0) | Verified: `node:sqlite` present, FTS5 + json1 compiled in |
| Renaming files | **Yes, per media type** — TV and Music need it; the mocks already show it | Becomes a declared capability, not a global rule |
| Movies/TV target layout | One organizer, Plex/Jellyfin conventions, selectable per library | Needs the path-template engine |
| Second media type | **Movies** (folder-per-movie) — keeps the folder-only invariant while the plugin seam is proven | Flat-file movies wait for Phase 7 |
| Metadata cache keys | Namespaced by provider | Fixes the `abbey road\|the beatles` collision before it can happen |

### Verified facts (don't re-litigate these)

- Electron 44.12 ships Node 24.23.0 and `require('node:sqlite')` works inside it — probed directly.
- `json_extract` and FTS5 are both compiled into that build.
- No native module, no `electron-rebuild`, no prebuilt download step. `git clone && npm install
  && npm start` stays true, which was a hard requirement.
- `node:sqlite` is still flagged **experimental** upstream: it emits a stability warning and the
  API could shift. Mitigation is the single `db/index.js` wrapper — if it ever breaks, swapping in
  `better-sqlite3` touches one file (at the cost of a native build step).
- `session.webRequest.onHeadersReceived` **does** fire for `file://` loads in Electron 44, and the
  CSP it sets is enforced there — probed in Dec 2026 with a page whose inline script the header
  blocked. So the header policy is what governs the packaged app. It lives in `src/shared/csp.mjs`,
  and the build writes the same policy into `dist/index.html`'s `<meta>`, so the two agree.
- Measured baselines, for noticing a regression: 1,097 real audiobooks — counts 10 ms, page 5 ms,
  duplicates 14 ms, one home card 10.6 ms. A generated 18,000-track music library — scan 2.1 s,
  enrichment 0.5 s, counts 32 ms, page 1–3 ms, duplicates 75 ms, search 44 ms, 25.0 MB per scan.

---

## Why a database

The app used to keep three JSON files plus `moves.log`, and each broke once there was more than one
library: `session.json` was rewritten whole on every flush, held one library and one scan, made the
renderer hold the entire library to count anything, and shared one cache key space across providers.
`snail-wrangler.db` (WAL, opened once in the main process) replaced them. **`moves.log` stays where it
is** — next to each library, append-only, and authoritative. The `move` / `move_batch` tables only
mirror it for the History screen.

---

## Things that are easy to break

Facts that were learned the hard way during Phases 0–9 and that CLAUDE.md does not already spell
out. Each was a bug or a deliberate deviation once; a refactor that "simplifies" one of these will
quietly bring the bug back.

- **`toItem` lets `extra` fill in what the name left unsaid** (`src/main/session.js`). An episode
  called `03.mkv` takes its season from the `Season 02` folder, and a track called `04.flac` takes
  almost everything from its tags; rebuilt from the name alone, the edit drawer re-proposed them
  into the wrong place. Neither the name nor `extra` may overwrite the core's own fields — `kind`
  decides which preflight guard applies.
- **Music's track pattern is `{{disc}-}{track:02}{ - {title}}`**, not `{disc?}{track:02} - {title}`.
  `{disc?}` drops its whole *segment*, and here the segment is the filename, so a single-disc album
  would have proposed no name at all. Same reason audiobooks write `{position:02 - }{title}`: the
  separator belongs to the number, or a standalone book is left with a stranded `" - "`.
- **Layout presets put their punctuation inside the braces** — `{title}{ ({year})}` — so a film
  with no year gets no stranded `()`. Every movie preset carries the edition, because two cuts of one
  film would otherwise propose one folder and preflight would refuse the pair.
- **The userData migration marker is a file, not a database row.** The `abs-organizer` copy has to
  happen before the database is opened, so its marker cannot live inside it. The JSON import's
  marker, by contrast, is an `app_setting` row written in the same transaction as the imported rows.
  Both copy; neither ever moves or deletes.
- **Partial scan scoping** (`library:scan-folder`): the scope is always the *top-level* folder the
  drop is in, never anything narrower, or one disc of an album gets classified as the whole album.
  The result is still a whole scan — rows outside the scope, and their skipped entries, are copied
  with proposals, approvals and hand edits intact. Classification runs over the whole library
  unless the type declares `classifiesLocally` (only music), and an outside item whose verdict
  changes, or that the last scan never finished, is proposed again. Every refusal (outside the
  library, the root itself, a hidden folder, a loose file, no full scan yet) happens *before* any
  running lookup is stopped.
- **One SQL fragment per filter answers both the tab's count and its list.** `test/filters.test.js`
  keeps the old JS predicates and asserts the SQL still agrees with them.
- **Preflight throws without the type's `looksLikeItemFolder`** rather than defaulting it — the
  default would quietly pass the one check that stops a book landing inside another book.
- **`src/shared/sidecars.mjs` uses no `node:path`** and takes the separator from the path it is
  given, because the renderer imports it too and must not promise a rename the executor won't do.
- **Movie folder-name heuristics:** a four-digit number is a year only inside film history (1888 to
  a few years out), which is what tells "Blade Runner 2049" from "Inception 2010". A trailing
  `-CAPS` is a release group only with no year to split on, in capitals, with more than one word
  surviving it — "Alien - Covenant", "Spider-Man" and "X-MEN" all have the shape of "x264-SPARKS".
  A year one out is a festival release, not a disagreement.
- **The release-noise and video-file rules are shared** by movies and TV (`media/release-noise.js`,
  `media/video.js`). Two copies would drift.
- **A TV show resolves once per folder name and a season's episode list once per season**, so two
  hundred episodes of one series cost two requests. `neverBulk` items are excluded from the bulk
  *counts* as well as the bulk actions, or "Select safe fixes (5)" turns out to mean three.
- **A case-only rename is not a collision.** On a case-insensitive volume both names stat as one
  entry; preflight and the executor both allow it via `sameEntry`. (Undo does not yet — see below.)
- **CLAUDE.md drift to fix when it is next edited:** the Movies section still says the scanner asks
  for `strayFiles`; the hook has been `filesIn` since Phase 8.

---

## Pre-release review (Dec 2026)

A read of the whole app before signed installs: main process, IPC, every media type, the renderer,
the tests and the build config. Each item below was checked against the code, and the ones marked
*verified* were reproduced against a temp-directory fixture. Release-readiness gaps that belong to
packaging are folded into Phase 10 instead of being listed twice.

### Must fix before release

- [x] **[Reliability] On macOS, closing the window and reopening it from the Dock leaves an app that
      cannot scan, browse or execute.** `registerHandlers(win, db)` runs once (`src/main/index.js:145`)
      and every handler closes over that first window; `activate` creates a new one
      (`index.js:153-155`) without re-binding. After that, `win.webContents.send` in scan progress
      (`src/main/ipc.js:462`) and execute progress (`ipc.js:850`) throw "Object has been destroyed",
      and `dialog.showOpenDialog(win)` (`ipc.js:182`) has a dead parent. Execute is the worst case:
      it has already appended `planned` events to `moves.log` (`ipc.js:834`) before the first send
      throws. Fix: resolve the target window at call time (`BrowserWindow.fromWebContents(event.sender)`
      or a `currentWindow()` getter) and guard every send with `isDestroyed()`.
- [x] **[Reliability] "Cancel scan" during the walk or tag read does not cancel — it produces a
      finished-looking scan where everything unresolved reads as "no match".** *Verified.* Cancel
      sets the placeholder run's flag and the provider's module-wide `_cancelled`
      (`ipc.js:617-627`), but `startScan` never checks `cancelled()` after `classifyAll`
      (`ipc.js:498-595`): it stores the scan and starts a fresh run with `cancelled: false`. Every
      `identify` then returns `{ metadata: null, error: null }` at once (`audnexus.js:96`, and the
      same line in `tmdb.js`, `tmdb-tv.js`, `musicbrainz.js`), so items are written as
      `pending: false` with no metadata and often no issue, and the scan is `done`, not
      `cancelled`. For music, a cancelled tag read also drops the unread tail (`pool.js`), so the
      stored scan silently holds part of the library. Fix: check `cancelled()` after the walk and
      after `classifyAll`; on cancel, either discard the scan or store it `cancelled` with every
      unvisited item left `pending`.
- [x] **[Reliability] Cancelling one library's lookups silently ruins another library's of the
      same type.** The `_cancelled` flag is per provider module, not per run, so cancelling
      audiobook library A while audiobook library B is enriching turns the rest of B into
      unmatched, un-flagged items and marks B `done` — which contradicts the "another library's
      scan is none of this one's business" comment at `ipc.js:434`. Fix: pass the run's own
      `isCancelled` into `identify` instead of a module flag, and keep the module flag only for
      aborting the request in flight.
- [x] **[Security/UX] Dropping a file or folder anywhere except the review list navigates the
      packaged app's window to it.** `will-navigate` allows any `file://` URL in production
      (`index.js:96-99`), and only `LibraryView` handles drops (`LibraryView.jsx:273-306`; even
      there, not while `scanning`). Dropping a folder on the home or settings screen replaces the
      app with a directory listing and no way back; dropping an `.html` file loads it **with the
      preload attached**, so it gets the whole `window.electron` bridge — execute, undo, update a
      library's root. Fix: allow navigation only to the exact `dist/index.html` URL, and add a
      document-level `dragover`/`drop` `preventDefault` in the renderer. *(The renderer half was
      already in `src/renderer/index.jsx` from the partial-scan commit; the main-process half is now
      `src/main/navigation.js`, which also stops a prefix match letting `localhost:51730` in dev.)*
- [x] **[Reliability] Undo refuses to reverse a case-only rename.** *Verified* on APFS:
      `brandon sanderson` → `Brandon Sanderson` moves, and its undo plan says "original location
      is occupied". `checkOne` uses a bare `fs.existsSync(undoTo)` (`src/main/history.js:43`) where
      preflight and the executor already use `sameEntry`. Fixing capitalisation is the commonest
      thing this tool does, so it is the commonest thing to want to undo. Fix: the same
      `existsSync && !sameEntry` test, plus a test beside the executor's.
- [x] **[Security/Release] Ship on patched dependencies.** The lockfile pins Electron **44.0.0**,
      which has a high advisory (compromised eMudhra intermediates, fixed in 44.9.1) and several
      moderate ones; 44.12 is current. `music-metadata` 11.15.0 has four DoS advisories (memory
      exhaustion and a parser loop, fixed in 11.16.0) — and it parses every file in a music
      library, in the main process. `npm audit` also flags vite 6.4.3 (dev server) and
      `concurrently`'s `shell-quote`, which only matter to developers but are one `npm audit fix`
      away. Fix: bump all of them and re-run the suite before the first signed build.
      *(Done within each major: Electron 44.12.0 (Node 24.23.0, `node:sqlite` with FTS5 and json1
      re-probed), music-metadata 11.16.1 (its dynamic `import()` re-checked inside Electron), vite
      6.4.6, concurrently 9.2.5, plus `npm audit fix`. Seven advisories remain, all in `minimatch`
      and `tar` under `electron-builder`; they are build-time only and clearing them needs
      `npm audit fix --force`, which changes electron-builder's major. Revisit with Phase 10's dist
      work.)*

### Should fix

- [x] **[Reliability] A scan interrupted by quitting shows a progress bar forever.** Quitting during
      a first scan's lookups — which take tens of minutes — leaves the scan row `enriching`.
      `scanSummary` reports that as `enriching: true` (`src/main/session.js:238`), so the review
      screen shows "Looking up metadata — 0 of N" with a "Stop looking up" button that has no run
      to stop (`LibraryView.jsx:361-372`), and never offers "Finish the lookups". Fix: at startup,
      mark any `scanning`/`enriching` scan `cancelled`, which the existing notice already handles.
- [x] **[Reliability] Carried approvals are not re-checked against the proposal the user saw.**
      `carryApprovals` matches on `rel_path` alone (`src/main/db/repo/items.js:396-405`), and
      preflight's "proposal changed since scan" compares the database with itself — the renderer
      sends what `items:approved` just read. So approve, change the layout, rescan, and the new
      proposal is approved without being looked at. The confirm dialog does list the moves, but
      the comment at `ipc.js:572-574` promises more than the code does. Fix: carry an approval only
      where `proposed_rel_path` is unchanged (one more condition in the subquery).
      *(Not in the subquery: the new scan has no proposals yet when approvals are carried. Each
      approval is instead revoked as enrichment writes a proposal that differs from the one
      approved.)*
- [x] **[Reliability] Execute and undo never yield the main thread.** Every rename is synchronous
      (`executor.js:142-245`, `history.js:119-147`) and `await executor.move()` resolves as a
      microtask, so a batch of hundreds of moves on a NAS holds the browser process for its whole
      length: the window stops responding and the progress bar has nothing to paint with. Fix:
      `await new Promise(setImmediate)` between moves (or move to `fs.promises`), and give undo a
      progress event too.
- [x] **[Reliability] The rate limiter lets concurrent callers through together.** *Verified:* four
      simultaneous callers of `rateLimiter(1000)` fire at 1, 1001, 1001, 1001 ms
      (`src/main/http.js:65-72`) — each computes its wait from the same `last`. Concurrency happens:
      an edit-drawer search during enrichment, or `refreshStale` running behind a new scan. For
      MusicBrainz, exceeding one a second is how a client gets blocked. Fix: chain the throttle on a
      promise so callers queue, and retry once on 429/503 honouring `Retry-After` instead of
      recording "HTTP 503" as a lookup failure.
- [x] **[Reliability] Stale cache entries are only ever refreshed for audiobooks.** The stale set is
      keyed on `enriched.metadata?.asin` (`ipc.js:330`), so a TMDB, TMDB TV or MusicBrainz entry
      past 90 days is served stale on every scan and `refreshById` — which all four types
      implement — is never called for it. Fix: key on `type.externalIdOf(enriched.metadata)`.
      *(Done, which fixes movies. TV and music are a separate gap, added under Nice to have: they
      never report a hit as stale at all, and their `externalIdOf` is an episode or track id while
      `refreshById` takes a show or release id.)*
- [x] **[Reliability] The journal can lose a whole undo, and a failed append can abort a batch.**
      `executeUndo` writes every `undone` event once, at the end (`history.js:145`), so a crash
      or a dropped NAS mid-undo leaves reversed folders the log still calls `moved`. In the
      executor, a `record()` that throws inside a `catch` (`executor.js:166-168`) escapes `move()`
      and rejects the whole `proposals:execute`, skipping the scan relocation and the DB mirror
      (`ipc.js:870-890`) for moves that did land. Fix: append per operation in undo, and catch
      journal failures in the executor and report them as the move's result.
- [x] **[Reliability] `sameEntry` trusts the inode alone.** It is the only thing standing between a
      rename and an existing file it would overwrite (POSIX `rename(2)` replaces a file silently),
      yet it answers "same" for any two paths with equal `ino`/`dev` (`src/main/preflight.js:45-53`)
      — hard links, and any filesystem that reports `ino` 0 (possible over SMB on Windows; not
      verified). Fix: accept it only when the two paths differ by case alone, and treat `ino === 0`
      as unknown.
- [x] **[Reliability/Release] No single-instance lock, and no handling of a database that will not
      open.** Two instances share the database and can run two executes over one library.
      `open(dbPath)` throwing (corrupt file, full disk) rejects `whenReady` and leaves a Dock icon
      with no window (`index.js:115-125`). `migrate` also proceeds happily on a database from a
      *newer* build (`db/migrations/index.js:17`). Fix: `app.requestSingleInstanceLock()` and focus
      the existing window; wrap startup in `dialog.showErrorBox`; refuse a `user_version` above
      `MIGRATIONS.length`.
- [x] **[UX] Errors arrive wrapped in Electron's IPC prefix.** "Error invoking remote method
      'library:scan': Error: …" is shown as-is on the home screen (`App.jsx:106`), after execute
      (`App.jsx:204`) and in library settings; only the partial scan strips it (`App.jsx:126`).
      Changing a root to one that already has a library of that type surfaces a raw
      "UNIQUE constraint failed" (`LibrarySettings.jsx:46`). Fix: unwrap once in the preload, and
      have `libraries:update` reuse `inspectRoot` and say "That folder is already X".
- [x] **[UX] What a scan skipped is counted but never shown.** The header says "12 folders skipped"
      (`LibraryView.jsx:329`) and nothing lists them, though `describeScan` sends every path and
      reason. That list is where CLAUDE.md says loose films, unplaceable episodes, unreadable
      folders and over-deep nesting are "reported". Fix: make the count a link to a simple list,
      and say "folders and files", since many of them are files.
- [x] **[UX] Wording that still assumes folders or audiobooks.** The confirm dialog says "Move N
      folders?" and "renames and relocates folders" for episodes and tracks
      (`ConfirmMoves.jsx:44,49,88`); the executing screen says "Moving folders…" (`App.jsx:277`);
      the search box says "Search title, author, path…" (`LibraryView.jsx:339`); the plan export's
      columns are `author, series, position, asin` for every type (`ipc.js:931-942`). Fix: take
      the noun from `type.unit`/`capabilities.moves`, the placeholder from `searchFields`, and the
      CSV columns from the type's `editFields`.

### Nice to have

- [x] **[Reliability] TV and music cache entries never go stale.** `tmdb-tv.js` and
      `musicbrainz.js` serve a cached hit without passing on its `stale` flag, so a show's or
      record's metadata is never refreshed however old it is. Wiring it in needs the id that was
      cached (show id, release id) rather than `externalIdOf`, which is the episode's or track's:
      have `identify` return the id to refresh alongside `stale`.
- [x] **[UX/Reliability] Emptied folders survive a move when the OS has left junk in them.**
      `pruneEmptyAncestors` needs `readdirSync(dir).length === 0` (`executor.js:183`), so a folder
      holding only `.DS_Store`, `._*`, `Thumbs.db` or `desktop.ini` — routine on a NAS browsed from a
      Mac — is left behind. It also climbs only two levels, so a track moved out of
      `Artist/Album/CD1/` leaves an empty `Artist/`. Fix: ignore that junk list when deciding
      "empty", and prune up to the type's role depth.
- [x] **[Reliability] `cache:stats` and `cache:clear` throw `ReferenceError: PROVIDER is not
      defined`** for a library id that no longer exists (`ipc.js:956`). *Verified.* Fix: return
      empty stats.
- [x] **[Security] The IPC surface trusts the renderer more than it needs to.** `libraries:update`
      writes `rootPath` and even `mediaType` with no main-side check (`ipc.js:91-102`,
      `db/repo/libraries.js:50-56`); `libraries:ensure` creates a library without `inspectRoot` and
      nothing in the renderer calls it (`preload.js:36`). Fix: drop `ensure` from the bridge,
      refuse `mediaType` in a patch, and re-inspect a changed root in the handler.
- [x] **[Security] API keys are stored in plain text and sent to the renderer.** The TMDB key lives
      in `library.options` and rides along in every home card (`session.js:48-58`). Fix: encrypt
      with `safeStorage` and send the renderer only whether a key is set.
- [x] **[Security] Plan export is open to CSV formula injection.** A folder name or provider title
      starting with `=`, `+`, `-` or `@` becomes a formula when the CSV is opened in a spreadsheet
      (`ipc.js:926-929`). Fix: prefix those cells with `'`. Also drop the leading `#` comment line,
      which spreadsheets read as the first data row.
- [x] **[Security] Tidy the CSP.** The header policy is the one enforced (see Verified facts), but
      `index.html`'s `<meta>` still allows `'unsafe-inline'` scripts and any `https:` image. Make
      them say the same thing so nobody relies on the weaker one.
- [x] **[Reliability] Preflight does not check name length.** A long title plus subtitle and ASIN
      can pass 255 bytes and fail with `ENAMETOOLONG` mid-batch. Fix: check every proposed segment's
      UTF-8 byte length in preflight.
- [x] **[Reliability] A custom layout can render without the item's own folder.** `validate` checks
      the last segment *has* a token, not that it can be non-empty (`templates.js:141-170`), so
      `{author}/{asin}` proposes a book with no ASIN as its author folder. Preflight usually refuses
      it as "destination already exists", but not always. Fix: refuse a proposal whose segment count
      is short of the pattern's non-optional segments.
- [x] **[UX] History says how many, never what.** A batch row is counts only
      (`HistoryView.jsx:56-77`), and a partial undo says "Reverted 3 of 5" with no reasons. Fix:
      expandable rows with each move's from/to, and the undo failures listed.
- [x] **[UX] The add-library flow is not a proper dialog.** No `role="dialog"`, no Escape, and a
      stray click on the backdrop throws away the whole flow (`AddLibrary.jsx:66-67`).
- [x] **[UX] Buttons that say where they don't go.** Summary's "Library config" and the review
      screen's back button ("Back to library config") both go to the home screen
      (`SummaryView.jsx:78`, `LibraryView.jsx:323`).
- [x] **[UX] The TMDB key's help text names themoviedb.org but does not link to it.** The window
      already routes `https:` links to the browser; give the setting a link.
- [x] **[Reliability] The global `concurrency` setting is stored and never read**
      (`session.js:28`). Remove it, or wire it to something, and update CLAUDE.md either way.

---

## Phase 10 — Ship

- [ ] DMG background for the new name
- [ ] Verify `git clone && npm install && npm start` on a clean machine — the whole point. Two
      things will trip it first:
  - [x] `vite.config.js` has `port: 5173` without `strictPort: true`. If 5173 is taken, Vite moves
        to 5174 while `wait-on` keeps waiting on 5173 — or worse, connects to whatever is there
  - [x] `engines` says `node >= 22`, but `node:sqlite` is only unflagged from 22.13, so `npm test`
        fails on an older 22. Say `>=22.13` (or `>=24`, which is what Electron runs)
  - [x] npm's install-script approvals can skip Electron's own `install.js`, which is what
        downloads the binary. Bumping Electron here left `node_modules/electron/dist` missing and
        `npm start` broken until `node node_modules/electron/install.js` was run by hand, with no
        error from `npm install`. A fresh clone hitting the same thing fails at the first step.
        Either document the approval or check for the binary in `prestart` and say what to run
- [x] Bump Electron and `music-metadata` first (see the review above) — signing a build on 44.0.0
      bakes the advisories in
- [ ] **macOS signing and notarization.** Nothing in `build` configures it yet. Add an explicit
      `build/entitlements.mac.plist` (Electron needs `allow-jit` and
      `allow-unsigned-executable-memory` under the hardened runtime), `hardenedRuntime: true`,
      `notarize` with the team id, and keep the Apple credentials in the environment, never the repo
- [ ] **macOS privacy prompts.** The whole app is reading `/Volumes`. Add
      `NSNetworkVolumesUsageDescription` and `NSRemovableVolumesUsageDescription` (and the
      Documents/Desktop/Downloads strings) under `mac.extendInfo`, then check on a clean Mac that
      the prompt appears and that a denial gives a readable error rather than an empty scan
- [ ] **Windows signing.** Unsigned NSIS installers hit SmartScreen. Decide on a certificate (or
      Azure Trusted Signing, which electron-builder 26 supports) before the first public build
- [ ] **Linux.** Launch the AppImage on Ubuntu 24.04: its AppArmor restriction on unprivileged user
      namespaces stops many Electron AppImages at the sandbox. Decide whether to ship a `.deb` too
- [ ] **Smoke-test the packaged build, not just the dev one.** The things only a packaged build
      exercises: the renderer's module script loading from `file://`, the header CSP, and
      `music-metadata` arriving through a dynamic `import()` from inside `app.asar`. Scan a small
      music fixture in a `--dir` build and confirm tags are read
- [x] **App menu.** With no menu set, the default one ships, including Toggle Developer Tools and a
      Reload that, after any accidental navigation, reloads the wrong page. Set a minimal menu
- [ ] **Auto-update: decide, and say so.** There is none. If 0.2.0 ships without it, the README
      should say updates are manual
- [ ] Try a real drag of a folder onto the review screen in the running app — the partial scan is
      covered by the ipc and scanner tests but has never been driven by hand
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

## Appendix B — Open questions

Not blocking; worth answering before the work that needs them.

1. **TMDB key** — per library or one global key reused by Movies and TV? *(Built per library: the
   key is a field on the movie and TV types, stored in `library.options`. Revisit if the typing
   grates — and if the key moves to `safeStorage` per the review above, a single global key may be
   the simpler thing to protect.)*

Answered questions are removed once acted on. So far: the repo rename (done in Phase 10), scan
retention (three per library), the add-library flow's display name (prefilled with the media
type's), and Plex vs Jellyfin (one organizer with a preset per library — a second convention is a
row in `templates`, not a second kind of library).
