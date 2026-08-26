const { transaction, bool, nullable, json, parseJson } = require('../index')

// Persistent metadata cache. Survives session clears and library path changes,
// so a rescan never re-fetches a book that has already been paid for. Caches
// confirmed misses too, so a failed lookup is not repeated either.
//
// Keys are namespaced by provider. The JSON cache this replaces had one flat
// `bySearch` map keyed on `"title|author"`, which would have handed a music
// lookup for `abbey road|the beatles` whatever the audiobook pipeline had
// stored under the same string. `key_type` separates a provider id from a
// search phrase within a provider.

const MAX_AGE_DAYS = 90
const MAX_AGE_MS = MAX_AGE_DAYS * 24 * 60 * 60 * 1000

function searchKey(title, author) {
  return `${(title || '').toLowerCase().trim()}|${(author || '').toLowerCase().trim()}`
}

function entry(r) {
  if (!r) return null
  return {
    metadata: parseJson(r.payload),
    notFound: !!r.not_found,
    reason: r.reason,
    matchScore: r.match_score,
    fetchedAt: r.fetched_at,
  }
}

function fresh(fetchedAt) {
  if (!fetchedAt) return false
  return Date.now() - new Date(fetchedAt).getTime() < MAX_AGE_MS
}

// Entries past MAX_AGE are returned with `stale: true` rather than withheld.
// Discarding them turned one rescan after ninety days into a full re-fetch of
// the entire library, all at once, with nothing to show meanwhile — and a
// ninety-day-old author and series are almost always still correct. The caller
// serves the stale answer immediately and refreshes it in the background.
//
// A stale *miss* is not served: "the provider had no record three months ago"
// is worth re-asking, and there is nothing to show in the meantime anyway.
function withStaleness(e) {
  if (!e) return null
  if (fresh(e.fetchedAt)) return e
  if (!e.metadata) return null
  return { ...e, stale: true }
}

function get(db, provider, keyType, key) {
  if (!key) return null
  const r = db.prepare(`
    SELECT payload, not_found, reason, match_score, fetched_at
    FROM metadata_cache WHERE provider = ? AND key_type = ? AND key = ?
  `).get(provider, keyType, key)
  return withStaleness(entry(r))
}

function set(db, provider, keyType, key, value, { fetchedAt = new Date().toISOString() } = {}) {
  if (!key) return
  db.prepare(`
    INSERT INTO metadata_cache (provider, key_type, key, payload, not_found, reason, match_score, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, key_type, key) DO UPDATE SET
      payload = excluded.payload, not_found = excluded.not_found, reason = excluded.reason,
      match_score = excluded.match_score, fetched_at = excluded.fetched_at
  `).run(
    provider, keyType, key,
    json(value?.metadata), bool(value?.notFound), nullable(value?.reason ?? null),
    value?.matchScore ?? null, fetchedAt
  )
}

function stats(db, provider) {
  const rows = db.prepare(`
    SELECT key_type, not_found, count(*) AS n FROM metadata_cache
    WHERE provider = ? GROUP BY key_type, not_found
  `).all(provider)
  const out = { asinHits: 0, asinMisses: 0, searchHits: 0, searchMisses: 0 }
  for (const r of rows) {
    const prefix = r.key_type === 'id' ? 'asin' : 'search'
    out[`${prefix}${r.not_found ? 'Misses' : 'Hits'}`] += r.n
  }
  return out
}

function clear(db, provider = null) {
  if (provider) db.prepare('DELETE FROM metadata_cache WHERE provider = ?').run(provider)
  else db.prepare('DELETE FROM metadata_cache').run()
}

function count(db, provider = null) {
  return provider
    ? db.prepare('SELECT count(*) AS n FROM metadata_cache WHERE provider = ?').get(provider).n
    : db.prepare('SELECT count(*) AS n FROM metadata_cache').get().n
}

// A provider-scoped view. Handed to the metadata clients so they can read and
// write without knowing which namespace they live in, and so a scan's writes
// can be wrapped in one transaction rather than committed one at a time.
function forProvider(db, provider) {
  return {
    provider,
    getById: id => get(db, provider, 'id', id),
    setById: (id, value) => set(db, provider, 'id', id, value),
    getBySearch: (title, author) => get(db, provider, 'search', searchKey(title, author)),
    setBySearch: (title, author, value) => set(db, provider, 'search', searchKey(title, author), value),
    batch: fn => transaction(db, fn),
  }
}

module.exports = {
  get, set, stats, clear, count, forProvider, searchKey,
  MAX_AGE_DAYS, MAX_AGE_MS,
}
