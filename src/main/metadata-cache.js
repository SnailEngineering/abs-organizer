const fs = require('fs')
const path = require('path')
const { app } = require('electron')

// Persistent on-disk cache for Audnexus lookups. Survives session clears
// and library path changes, so a rescan never re-fetches a known book.
// Caches both hits (with the full normalized metadata) and confirmed
// "not found" results, so failed lookups also don't re-hit the API.

const SCHEMA_VERSION = 1
const MAX_AGE_DAYS = 90
const MAX_AGE_MS = MAX_AGE_DAYS * 24 * 60 * 60 * 1000

let cache = null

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
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), JSON.stringify(cache, null, 2))
}

function fresh(entry) {
  if (!entry?.fetchedAt) return false
  return Date.now() - new Date(entry.fetchedAt).getTime() < MAX_AGE_MS
}

function getByAsin(asin) {
  if (!asin) return null
  const e = load().byAsin[asin]
  return fresh(e) ? e : null
}

function setByAsin(asin, entry) {
  if (!asin) return
  load().byAsin[asin] = { ...entry, fetchedAt: new Date().toISOString() }
}

function searchKey(title, author) {
  return `${(title || '').toLowerCase().trim()}|${(author || '').toLowerCase().trim()}`
}

function getBySearch(title, author) {
  const e = load().bySearch[searchKey(title, author)]
  return fresh(e) ? e : null
}

function setBySearch(title, author, entry) {
  load().bySearch[searchKey(title, author)] = { ...entry, fetchedAt: new Date().toISOString() }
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
  save()
}

module.exports = { load, save, getByAsin, setByAsin, getBySearch, setBySearch, stats, clear }
