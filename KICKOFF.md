# Kickoff prompt — Snail Wrangler build-out

Paste the block below into a fresh Claude Code session in this repo. (Or just say
"follow KICKOFF.md" — it amounts to the same thing.)

---

Read `TODO.md` first, then `CLAUDE.md`, then skim `design-sprint/` (the mocks are the visual
target; `design-sprint/README.md` explains what they are).

`TODO.md` is the plan of record for turning this repo from `abs-organizer` into **Snail Wrangler**,
a multi-library media organizer. Your job is to work through it systematically, top to bottom.

## How to work

**One task at a time, in the order written.** The phases are sequenced deliberately and the
ordering carries real dependencies — the database lands before the home screen because the library
cards need per-library aggregates; the plugin seam is extracted with only one implementation before
a second media type exists; file-rename support is its own phase with its own tests before TV or
Music depend on it. Doing Phase N+1 before Phase N is how this ends up with two hardcoded pipelines
and `if (mediaType === 'music')` scattered through `ipc.js`. Don't skip ahead, and don't batch
several phases into one pass.

**Tick the checkboxes in `TODO.md` as you complete them**, in the same commit as the work.

**Work until the current phase's "Done when" line is satisfied, then stop and summarise.** Don't
try to run the whole plan in one sitting.

## Verification gates

- `npm test` is the net. The baseline is **147 passing tests** — run it first to confirm that's
  still true before touching anything.
- Every phase must leave the suite green. **If a change requires weakening or deleting an existing
  assertion, stop and say so** rather than editing the test — in a refactor that's a signal the
  abstraction is wrong, not that the test is stale.
- Add tests for new behaviour as you go; each phase in `TODO.md` names the ones worth having.
- For phases with UI work, actually launch the app (`npm start`) and look at it. The mocks in
  `design-sprint/` are the reference.

## Safety

This tool moves folders on disk. The user's real library is at `/Volumes/CoyoteLake/Audiobooks`
and it is **not** a test fixture.

- Never point an execute, undo, or destructive filesystem operation at a real library path.
- Build scan/move fixtures in a temp directory. The existing tests show the pattern
  (`fs.mkdtempSync`, and the `Module._load` stub in `test/metadata-cache.test.js` for anything
  that reaches for Electron's `userData`).
- Migration work touches `~/Library/Application Support/abs-organizer/`. **Copy, never move or
  delete** — that directory holds the only copy of a 1,899-entry metadata cache and a scan of 1,097
  books. Take the `db.backup()` snapshot the plan asks for before any import runs.

## Committing

Commit at each logical unit of work — roughly, every checkbox or small coherent group of them. Not
once per phase, and not once per file touched.

Match the existing history's style exactly: `type(scope): lowercase imperative subject`, where the
subject says what changed *for the user* and often why. Scopes are domain names, not paths.

    feat(cache): serve expired metadata immediately and refresh it behind the scenes
    fix(classify): stop calling every normally-named book an anomaly
    perf(scan): show the library immediately and look up metadata behind it
    fix(security): sandbox the renderer and lock down what it can reach

Not `feat: update files` or `refactor: phase 1`.

Work on a branch per phase (`phase-1-sqlite`, `phase-2-multi-library`, …) and merge to `main` when
the phase's "Done when" is met. If the user would rather commit straight to `main`, they'll say so.

## Don't re-derive these — they were checked, not assumed

- Electron 33 ships Node 20.18 and has **no** `node:sqlite`. Electron 44 ships Node 24.18.1 and
  does, with FTS5 and json1 compiled in. Probed directly by running a script inside both binaries.
  This is why Phase 0 upgrades Electron: it buys SQLite with zero native modules, which is what
  keeps `git clone && npm install && npm start` working.
- `node:sqlite` is still flagged experimental upstream and emits a stability warning. That's known
  and accepted; the mitigation is the single `db/index.js` wrapper.
- The metadata cache is **write-through** — `fetchMetadata` stores search-resolved hits under their
  ASIN at the moment they resolve. All 1,053 books in the current session with metadata already
  have their ASIN in `metadata-cache.json` (988 distinct). So harvesting `session.json` for Audible
  lookups recovers nothing *today*; it's in the plan for the cache-cleared case.
- What *is* unique to `session.json`: the scan itself (a ~16-minute rebuild) and hand-edited items,
  which `proposals:rebuild` writes to the session and never to the cache.

## When to stop and ask

- The five open questions in `TODO.md` Appendix C — answer them when the phase that needs them
  arrives, don't guess early. The plan states an assumed answer for each; confirm before building on it.
- Anything that would weaken the safety model: the "never touch files inside a book folder"
  invariant for audiobooks, preflight's guards, or the `moves.log` journal.
- Anything where the plan turns out to be wrong once you're inside the code. Say so plainly and
  propose the correction — `TODO.md` is a plan, not a contract.

Start with Phase 0.
