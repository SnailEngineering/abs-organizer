// Migration 001 — the whole schema.
//
// Paths are stored relative to `library.root_path` throughout. The JSON store
// this replaces kept absolute paths, so remounting the NAS anywhere else
// invalidated a scan that was otherwise still perfectly good.
module.exports = `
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
  extra             TEXT NOT NULL DEFAULT '{}',  -- JSON, media-type scan facts (disc sets, …)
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
  ordinal  INTEGER NOT NULL DEFAULT 0,  -- the order computeIssues emitted them in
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
`
