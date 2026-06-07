# abs-organizer

A cross-platform Electron + Node.js tool that scans an AudioBookshelf library on a NAS, fetches metadata from the Audnexus API (the same API ABS uses internally), and helps you reorganize the folder structure into a consistent format — with a visual UI showing cover art, current path, and proposed path before anything moves on disk.

## Stack

- **Electron + Node.js** — cross-platform desktop app (Mac/Windows/Linux)
- **Frontend**: React (in the renderer process)
- **Metadata**: [Audnexus API](https://api.audnex.us) — no auth required, lookup by ASIN or title search
- **File ops**: Node `fs` — folder moves only, never renames files inside a folder
- **Package manager**: npm
- **Entry point**: `npm start`

## Target directory structure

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

NAS mounted at `/Volumes/CoyoteLake/Audiobooks` (or configurable in app settings).

## Known problem patterns to detect and fix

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
Same book appears in multiple places (e.g., once at author root with ASIN, again inside a series subfolder without number prefix).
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

## Audnexus API

Base URL: `https://api.audnex.us`

Key endpoints:
- `GET /books/{asin}` — full book detail (title, authors, series, series position, cover image URL)
- `GET /books?title={title}&author={author}` — search by title/author

No API key required. Rate-limit politely (1 req/s is fine).

## App workflow

1. **Scan** — walk the library root, build a tree of all book-level folders
2. **Classify** — tag each folder as: `clean`, `needs_number`, `flat_books`, `ep_export`, `duplicate`, `root_level_series_book`, or `anomaly`
3. **Fetch metadata** — for each non-clean folder, query Audnexus (ASIN lookup if available, title search otherwise)
4. **Review UI** — show a list of proposed changes: current path → new path, with cover art, author, series, confidence score
5. **Approve / edit / skip** — user acts on each proposal; bulk-approve by author or problem type is a nice-to-have
6. **Execute** — move folders in a single pass, write a `moves.log` JSON file alongside for manual undo
7. **Summary** — show what moved, what was skipped, what failed

## Key constraints

- **Never rename or touch files inside a book folder** — ABS uses content hashes to re-identify moved folders; renaming internal files breaks that
- **Dry run first** — always show the full proposed change list before any fs operation
- **Moves log** — write `moves.log` (JSON array of `{from, to, timestamp}`) after every run so moves can be manually undone
- **NAS access** — assumes library path is locally mounted; no SFTP layer in v1

## Repo

https://github.com/SnailEngineering/abs-organizer  
License: MIT
