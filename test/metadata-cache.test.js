const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

// metadata-cache reaches for electron's userData directory. Point it at a
// scratch directory so the real cache is never touched by the suite.
const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'abs-cache-'))
const originalLoad = Module._load
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { getPath: () => USER_DATA } }
  return originalLoad.call(this, request, ...rest)
}

const cache = require('../src/main/metadata-cache')
const cacheFile = () => path.join(USER_DATA, 'metadata-cache.json')

test.beforeEach(() => {
  try { fs.unlinkSync(cacheFile()) } catch { /* not there yet */ }
  cache.clear()
})

const meta = asin => ({ asin, title: 'T', authors: ['A'], seriesName: null, seriesPosition: null })

test('cache: a stored entry comes back', () => {
  cache.setByAsin('B00000001', { metadata: meta('B00000001') })
  assert.equal(cache.getByAsin('B00000001').metadata.asin, 'B00000001')
  assert.equal(cache.getByAsin('B00000002'), null)
})

test('cache: search entries are keyed on title and author together', () => {
  cache.setBySearch('Warbreaker', 'Brandon Sanderson', { metadata: meta('B1') })
  assert.ok(cache.getBySearch('warbreaker', 'brandon sanderson'), 'lookup is case-insensitive')
  assert.equal(cache.getBySearch('Warbreaker', 'Someone Else'), null)
})

test('cache: a confirmed miss is remembered so it is not re-fetched', () => {
  cache.setBySearch('Nonexistent', null, { metadata: null, notFound: true })
  assert.equal(cache.getBySearch('Nonexistent', null).notFound, true)
})

test('cache: writes are persisted automatically, not only at the end of a scan', () => {
  // The regression this guards: save() was called once when enrichment
  // finished, so quitting partway through a long first scan threw away every
  // lookup it had already paid for.
  for (let i = 0; i < cache.AUTOSAVE_EVERY; i++) {
    cache.setByAsin(`B0000${String(i).padStart(4, '0')}`, { metadata: meta('x') })
  }
  assert.ok(fs.existsSync(cacheFile()), 'cache should have written itself by now')
  assert.equal(cache.pendingWrites(), 0)

  const onDisk = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'))
  assert.equal(Object.keys(onDisk.byAsin).length, cache.AUTOSAVE_EVERY)
})

test('cache: entries below the autosave threshold are still counted as pending', () => {
  cache.setByAsin('B00000001', { metadata: meta('B00000001') })
  assert.equal(cache.pendingWrites(), 1)
})

test('cache: an explicit save flushes whatever is pending', () => {
  cache.setByAsin('B00000009', { metadata: meta('B00000009') })
  cache.save()
  assert.equal(cache.pendingWrites(), 0)
  const onDisk = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'))
  assert.ok(onDisk.byAsin.B00000009)
})

test('cache: stats separate hits from confirmed misses', () => {
  cache.setByAsin('B00000001', { metadata: meta('B00000001') })
  cache.setByAsin('B00000002', { metadata: null, notFound: true })
  cache.setBySearch('Found', null, { metadata: meta('B3') })
  const s = cache.stats()
  assert.equal(s.asinHits, 1)
  assert.equal(s.asinMisses, 1)
  assert.equal(s.searchHits, 1)
})

test('cache: clear empties the store and the file', () => {
  cache.setByAsin('B00000001', { metadata: meta('B00000001') })
  cache.clear()
  assert.equal(cache.getByAsin('B00000001'), null)
  assert.deepEqual(JSON.parse(fs.readFileSync(cacheFile(), 'utf8')).byAsin, {})
})

// --- Staleness -----------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000
const daysAgo = n => new Date(Date.now() - n * DAY_MS).toISOString()

// Seed the cache file directly and load a fresh copy of the module, so the
// on-disk timestamps are what the freshness check actually sees.
function loadCacheWith(byAsin) {
  fs.writeFileSync(cacheFile(), JSON.stringify({ version: 1, byAsin, bySearch: {} }))
  delete require.cache[require.resolve('../src/main/metadata-cache')]
  return require('../src/main/metadata-cache')
}

test('cache: an expired hit is still served, marked stale', () => {
  // The regression this guards: expired entries were withheld, so one rescan
  // ninety days on re-fetched the whole library at once with nothing to show
  // meanwhile. A ninety-day-old author and series are almost always right.
  const c = loadCacheWith({
    B00000011: { metadata: meta('B00000011'), fetchedAt: daysAgo(91) },
  })
  const entry = c.getByAsin('B00000011')
  assert.ok(entry, 'a stale hit should still be served')
  assert.equal(entry.stale, true)
  assert.equal(entry.metadata.asin, 'B00000011')
})

test('cache: an expired miss is withheld so it gets re-asked', () => {
  const c = loadCacheWith({
    B00000012: { metadata: null, notFound: true, fetchedAt: daysAgo(91) },
  })
  assert.equal(c.getByAsin('B00000012'), null)
})

test('cache: a recent entry is served without the stale marker', () => {
  const c = loadCacheWith({
    B00000013: { metadata: meta('B00000013'), fetchedAt: daysAgo(1) },
    B00000014: { metadata: null, notFound: true, fetchedAt: daysAgo(1) },
  })
  assert.equal(c.getByAsin('B00000013').stale, undefined)
  assert.equal(c.getByAsin('B00000014').notFound, true, 'a recent miss is still honoured')
})
