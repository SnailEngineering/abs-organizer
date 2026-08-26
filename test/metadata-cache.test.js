const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { open } = require('../src/main/db')
const cacheRepo = require('../src/main/db/repo/cache')

// The cache used to be a JSON file the module rewrote in full, so these tests
// stubbed Electron's userData directory. It is now a table, so they open a
// scratch database instead. The autosave-threshold and pending-write cases are
// gone with the mechanism they described: a write is one indexed upsert, so
// there is nothing to batch and nothing to lose by not flushing.

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cache-'))
  const db = open(path.join(dir, 'snail-wrangler.db'))
  return { db, cache: cacheRepo.forProvider(db, 'audnexus') }
}

const meta = asin => ({ asin, title: 'T', authors: ['A'], seriesName: null, seriesPosition: null })

test('cache: a stored entry comes back', () => {
  const { db, cache } = fresh()
  cache.setById('B00000001', { metadata: meta('B00000001') })
  assert.equal(cache.getById('B00000001').metadata.asin, 'B00000001')
  assert.equal(cache.getById('B00000002'), null)
  db.close()
})

test('cache: search entries are keyed on title and author together', () => {
  const { db, cache } = fresh()
  cache.setBySearch('Warbreaker', 'Brandon Sanderson', { metadata: meta('B1') })
  assert.ok(cache.getBySearch('warbreaker', 'brandon sanderson'), 'lookup is case-insensitive')
  assert.equal(cache.getBySearch('Warbreaker', 'Someone Else'), null)
  db.close()
})

test('cache: a confirmed miss is remembered so it is not re-fetched', () => {
  const { db, cache } = fresh()
  cache.setBySearch('Nonexistent', null, { metadata: null, notFound: true })
  assert.equal(cache.getBySearch('Nonexistent', null).notFound, true)
  db.close()
})

test('cache: a write is durable the moment it is made', () => {
  // The regression this guards: the JSON cache persisted every twenty-five
  // entries, so quitting partway through a long first scan threw away the
  // lookups it had already paid for.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cache-'))
  const file = path.join(dir, 'snail-wrangler.db')

  const first = open(file)
  cacheRepo.forProvider(first, 'audnexus').setById('B00000001', { metadata: meta('B00000001') })
  first.close()

  const second = open(file)
  assert.equal(cacheRepo.forProvider(second, 'audnexus').getById('B00000001').metadata.asin, 'B00000001')
  second.close()
})

test('cache: an identical search phrase for two providers does not collide', () => {
  // `abbey road|the beatles` is a plausible key for both an album lookup and
  // an audiobook one. The flat JSON map had a single key space, so whichever
  // pipeline wrote last would have answered for the other.
  const { db } = fresh()
  const books = cacheRepo.forProvider(db, 'audnexus')
  const music = cacheRepo.forProvider(db, 'musicbrainz')

  books.setBySearch('Abbey Road', 'The Beatles', { metadata: { title: 'Abbey Road: The Book' } })
  music.setBySearch('Abbey Road', 'The Beatles', { metadata: { title: 'Abbey Road' } })

  assert.equal(books.getBySearch('Abbey Road', 'The Beatles').metadata.title, 'Abbey Road: The Book')
  assert.equal(music.getBySearch('Abbey Road', 'The Beatles').metadata.title, 'Abbey Road')
  db.close()
})

test('cache: an id and a search phrase with the same text are different keys', () => {
  const { db, cache } = fresh()
  cache.setById('B00000001', { metadata: meta('B00000001') })
  assert.equal(cache.getBySearch('B00000001', null), null)
  db.close()
})

test('cache: stats separate hits from confirmed misses', () => {
  const { db, cache } = fresh()
  cache.setById('B00000001', { metadata: meta('B00000001') })
  cache.setById('B00000002', { metadata: null, notFound: true })
  cache.setBySearch('Found', null, { metadata: meta('B3') })

  const s = cacheRepo.stats(db, 'audnexus')
  assert.equal(s.asinHits, 1)
  assert.equal(s.asinMisses, 1)
  assert.equal(s.searchHits, 1)
  db.close()
})

test('cache: stats count only the provider asked about', () => {
  const { db, cache } = fresh()
  cache.setById('B00000001', { metadata: meta('B00000001') })
  cacheRepo.forProvider(db, 'tmdb').setById('550', { metadata: { title: 'Fight Club' } })

  assert.equal(cacheRepo.stats(db, 'audnexus').asinHits, 1)
  assert.equal(cacheRepo.stats(db, 'tmdb').asinHits, 1)
  db.close()
})

test('cache: clear empties the store', () => {
  const { db, cache } = fresh()
  cache.setById('B00000001', { metadata: meta('B00000001') })
  cacheRepo.clear(db)
  assert.equal(cache.getById('B00000001'), null)
  assert.equal(cacheRepo.count(db), 0)
  db.close()
})

test('cache: clearing one provider leaves the others alone', () => {
  const { db, cache } = fresh()
  cache.setById('B00000001', { metadata: meta('B00000001') })
  cacheRepo.forProvider(db, 'tmdb').setById('550', { metadata: { title: 'Fight Club' } })

  cacheRepo.clear(db, 'audnexus')

  assert.equal(cache.getById('B00000001'), null)
  assert.ok(cacheRepo.forProvider(db, 'tmdb').getById('550'))
  db.close()
})

// --- Staleness -----------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000
const daysAgo = n => new Date(Date.now() - n * DAY_MS).toISOString()

test('cache: an expired hit is still served, marked stale', () => {
  // The regression this guards: expired entries were withheld, so one rescan
  // ninety days on re-fetched the whole library at once with nothing to show
  // meanwhile. A ninety-day-old author and series are almost always right.
  const { db } = fresh()
  cacheRepo.set(db, 'audnexus', 'id', 'B00000011', { metadata: meta('B00000011') }, { fetchedAt: daysAgo(91) })

  const entry = cacheRepo.get(db, 'audnexus', 'id', 'B00000011')
  assert.ok(entry, 'a stale hit should still be served')
  assert.equal(entry.stale, true)
  assert.equal(entry.metadata.asin, 'B00000011')
  db.close()
})

test('cache: an expired miss is withheld so it gets re-asked', () => {
  const { db } = fresh()
  cacheRepo.set(db, 'audnexus', 'id', 'B00000012', { metadata: null, notFound: true }, { fetchedAt: daysAgo(91) })
  assert.equal(cacheRepo.get(db, 'audnexus', 'id', 'B00000012'), null)
  db.close()
})

test('cache: a recent entry is served without the stale marker', () => {
  const { db } = fresh()
  cacheRepo.set(db, 'audnexus', 'id', 'B00000013', { metadata: meta('B00000013') }, { fetchedAt: daysAgo(1) })
  cacheRepo.set(db, 'audnexus', 'id', 'B00000014', { metadata: null, notFound: true }, { fetchedAt: daysAgo(1) })

  assert.equal(cacheRepo.get(db, 'audnexus', 'id', 'B00000013').stale, undefined)
  assert.equal(cacheRepo.get(db, 'audnexus', 'id', 'B00000014').notFound, true, 'a recent miss is still honoured')
  db.close()
})

test('cache: refreshing a stale entry restarts its clock', () => {
  const { db, cache } = fresh()
  cacheRepo.set(db, 'audnexus', 'id', 'B00000015', { metadata: meta('B00000015') }, { fetchedAt: daysAgo(91) })
  assert.equal(cache.getById('B00000015').stale, true)

  cache.setById('B00000015', { metadata: meta('B00000015') })
  assert.equal(cache.getById('B00000015').stale, undefined)
  db.close()
})

test('cache: a region miss carries its reason so it can be told from a real one', () => {
  const { db, cache } = fresh()
  cache.setById('B00000016', { metadata: null, notFound: true, reason: 'book_not_found' })
  assert.equal(cache.getById('B00000016').reason, 'book_not_found')
  db.close()
})
