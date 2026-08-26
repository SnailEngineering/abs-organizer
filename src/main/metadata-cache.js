const fs = require('fs')
const path = require('path')
const { app } = require('electron')
const { writeFileAtomic } = require('./atomic')

// Persistent on-disk cache for Audnexus lookups. Survives session clears
// and library path changes, so a rescan never re-fetches a known book.
// Caches both hits (with the full normalized metadata) and confirmed
// "not found" results, so failed lookups also don't re-hit the API.

const SCHEMA_VERSION = 1
const MAX_AGE_DAYS = 90
const MAX_AGE_MS = MAX_AGE_DAYS * 24 * 60 * 60 * 1000

// How many new entries may accumulate before the cache is written out.
// Persisting only at the end of a scan meant a crash or a quit at minute 15
// of a 16-minute first run lost every lookup it had paid for. Small enough
// that a loss costs seconds; large enough that a 1,000-book scan writes the
// file a few dozen times rather than a thousand.
const AUTOSAVE_EVERY = 25

let cache = null
let unsaved = 0

function file() {
  return path.join(app.getPath('userData'), 'metadata-cache.json')
}

function load() {
  if (cache) return cache
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'))
    if (raw?.version === SCHEMA_VERSION) {
      cache = raw
      return cache
    }
  } catch {
    // missing or unreadable
  }
  cache = { version: SCHEMA_VERSION, byAsin: {}, bySearch: {} }
  return cache
}

function save() {
  if (!cache) return
  writeFileAtomic(file(), JSON.stringify(cache))
  unsaved = 0
}

// Called after every write. Persisting is the cache's own responsibility, so
// a caller cannot lose a scan's worth of lookups by forgetting to flush.
function autosave() {
  unsaved++
  if (unsaved < AUTOSAVE_EVERY) return
  try {
    save()
  } catch {
    // A cache that cannot be written is a performance problem, not a
    // correctness one — the scan continues and the next attempt may succeed.
  }
}

function pendingWrites() {
  return unsaved
}

function fresh(entry) {
  if (!entry?.fetchedAt) return false
  return Date.now() - new Date(entry.fetchedAt).getTime() < MAX_AGE_MS
}

// Entries past MAX_AGE are returned with `stale: true` rather than withheld.
// Discarding them turned one rescan after ninety days into a full re-fetch of
// the entire library, all at once, with nothing to show meanwhile — and a
// ninety-day-old author and series are almost always still correct. The
// caller serves the stale answer immediately and refreshes it in the
// background.
//
// A stale *miss* is not served: "Audnexus had no record three months ago" is
// worth re-asking, and there is nothing to show in the meantime anyway.
function withStaleness(entry) {
  if (!entry) return null
  if (fresh(entry)) return entry
  if (!entry.metadata) return null
  return { ...entry, stale: true }
}

function getByAsin(asin) {
  if (!asin) return null
  return withStaleness(load().byAsin[asin])
}

function setByAsin(asin, entry) {
  if (!asin) return
  load().byAsin[asin] = { ...entry, fetchedAt: new Date().toISOString() }
  autosave()
}

function searchKey(title, author) {
  return `${(title || '').toLowerCase().trim()}|${(author || '').toLowerCase().trim()}`
}

function getBySearch(title, author) {
  return withStaleness(load().bySearch[searchKey(title, author)])
}

function setBySearch(title, author, entry) {
  load().bySearch[searchKey(title, author)] = { ...entry, fetchedAt: new Date().toISOString() }
  autosave()
}

function stats() {
  const c = load()
  const asins = Object.values(c.byAsin)
  const searches = Object.values(c.bySearch)
  return {
    asinHits: asins.filter(e => e.metadata).length,
    asinMisses: asins.filter(e => e.notFound).length,
    searchHits: searches.filter(e => e.metadata).length,
    searchMisses: searches.filter(e => e.notFound).length,
  }
}

function clear() {
  cache = { version: SCHEMA_VERSION, byAsin: {}, bySearch: {} }
  unsaved = 0
  save()
}

module.exports = {
  load, save, getByAsin, setByAsin, getBySearch, setBySearch, stats, clear,
  pendingWrites, AUTOSAVE_EVERY,
}
