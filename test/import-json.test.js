const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { open } = require('../src/main/db')
const { importLegacyJson, MARKER } = require('../src/main/db/import-json')
const settingsRepo = require('../src/main/db/repo/settings')
const librariesRepo = require('../src/main/db/repo/libraries')
const scansRepo = require('../src/main/db/repo/scans')
const itemsRepo = require('../src/main/db/repo/items')
const cacheRepo = require('../src/main/db/repo/cache')

const ROOT = '/Volumes/CoyoteLake/Audiobooks'
const SCANNED_AT = '2026-08-26T00:19:04.782Z'
const OLD_FETCH = '2026-01-02T03:04:05.000Z'
// Recent enough that the ninety-day staleness rule still serves it back.
const RECENT_FETCH = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

function book(relativePath, extra = {}) {
  return {
    path: `${ROOT}/${relativePath}`,
    relativePath,
    depth: relativePath.split('/').length - 1,
    segments: relativePath.split('/'),
    folderName: relativePath.split('/').pop(),
    asin: null,
    classification: 'clean',
    notInAuthorFolder: false,
    metadata: null,
    proposedPath: null,
    confidence: 0,
    changed: false,
    proposedRelativePath: null,
    diff: null,
    structural: false,
    cosmetic: false,
    issues: [],
    lookupError: null,
    pending: false,
    ...extra,
  }
}

const SESSION = {
  version: 2,
  libraryPath: ROOT,
  scannedAt: SCANNED_AT,
  total: 3,
  books: [
    book('Books/Warbreaker [B003EZYDBO]', {
      asin: 'B003EZYDBO',
      classification: 'flat_books',
      notInAuthorFolder: true,
      metadata: { asin: 'B003EZYDBO', title: 'Warbreaker', authors: ['Brandon Sanderson'] },
      proposedPath: `${ROOT}/Brandon Sanderson/Warbreaker [B003EZYDBO]`,
      proposedRelativePath: 'Brandon Sanderson/Warbreaker [B003EZYDBO]',
      confidence: 1,
      changed: true,
      structural: true,
      diff: { changed: true, structural: true },
      issues: [{ code: 'flat_books', label: 'No author folder', severity: 'error' }],
    }),
    book('Brandon Sanderson/Reckoners/04 - Lux [B0979GG9T2]', {
      asin: 'B0979GG9T2',
      edited: true,
      metadata: {
        asin: 'B0979GG9T2', title: 'Lux', authors: ['Brandon Sanderson'],
        seriesName: 'Reckoners', seriesPosition: '4',
      },
      confidence: 1,
    }),
    book('Will Wight/Cradle/Bloodline', {
      classification: 'needs_number',
      multiDisc: true,
      discCount: 3,
      issues: [{ code: 'needs_number', label: 'Missing series number', severity: 'warning' }],
    }),
  ],
  skipped: [
    { path: `${ROOT}/Daniel H. Wilson/Amped`, relativePath: 'Daniel H. Wilson/Amped', reason: 'no audio files' },
  ],
  scan: { cancelled: false, enriching: false, analysed: 3, discovered: 3, apiCalls: 7, apiErrors: 1, completedAt: SCANNED_AT },
  approvedPaths: [`${ROOT}/Books/Warbreaker [B003EZYDBO]`],
}

const CACHE = {
  version: 1,
  byAsin: {
    B003EZYDBO: { metadata: { asin: 'B003EZYDBO', title: 'Warbreaker' }, fetchedAt: OLD_FETCH },
    B0979GG9T2: {
      // What Audible actually returned, which the hand edit disagrees with.
      metadata: { asin: 'B0979GG9T2', title: 'Lux', seriesName: 'Texas Reckoners series', seriesPosition: '1' },
      fetchedAt: OLD_FETCH,
    },
    B000MISSING: { metadata: null, notFound: true, reason: 'book_not_found', fetchedAt: RECENT_FETCH },
  },
  bySearch: {
    'warbreaker|brandon sanderson': { metadata: { asin: 'B003EZYDBO' }, matchScore: 0.9, fetchedAt: OLD_FETCH },
  },
}

function fixture({ settings = { libraryPath: ROOT, region: 'us' }, session = SESSION, cache = CACHE } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-import-'))
  if (settings) fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify(settings))
  if (session) fs.writeFileSync(path.join(userDataDir, 'session.json'), JSON.stringify(session))
  if (cache) fs.writeFileSync(path.join(userDataDir, 'metadata-cache.json'), JSON.stringify(cache))
  const dbPath = path.join(userDataDir, 'snail-wrangler.db')
  return { userDataDir, dbPath, db: open(dbPath) }
}

test('import: a full set of JSON files produces the expected rows', async () => {
  const { db, userDataDir, dbPath } = fixture()
  const result = await importLegacyJson(db, { userDataDir, dbPath })

  assert.deepEqual(result.imported.sort(), ['metadata-cache.json', 'session.json', 'settings.json'])
  assert.equal(result.counts.libraries, 1)
  assert.equal(result.counts.items, 3)
  assert.equal(result.counts.skipped, 1)
  assert.equal(result.counts.approved, 1)
  assert.equal(result.counts.edited, 1)
  assert.equal(result.counts.cacheById, 3)
  assert.equal(result.counts.cacheBySearch, 1)

  const [library] = librariesRepo.list(db)
  assert.equal(library.rootPath, ROOT)
  assert.equal(library.mediaType, 'audiobooks')
  assert.deepEqual(library.options, { region: 'us' })

  const scan = scansRepo.latest(db, library.id)
  assert.equal(scan.startedAt, SCANNED_AT)
  assert.equal(scan.status, 'done')
  assert.equal(scan.analysed, 3)
  assert.equal(scan.apiCalls, 7)
  assert.equal(scan.apiErrors, 1)
  db.close()
})

test('import: paths are stored relative to the library root', async () => {
  const { db, userDataDir, dbPath } = fixture()
  await importLegacyJson(db, { userDataDir, dbPath })
  const [library] = librariesRepo.list(db)
  const scan = scansRepo.latest(db, library.id)

  const rels = itemsRepo.listForScan(db, scan.id).map(i => i.relPath)
  assert.deepEqual(rels, [
    'Books/Warbreaker [B003EZYDBO]',
    'Brandon Sanderson/Reckoners/04 - Lux [B0979GG9T2]',
    'Will Wight/Cradle/Bloodline',
  ])
  assert.ok(!rels.some(r => r.startsWith('/')), 'nothing absolute survives the import')
  db.close()
})

test('import: an item keeps its proposal, issues, approval and scan facts', async () => {
  const { db, userDataDir, dbPath } = fixture()
  await importLegacyJson(db, { userDataDir, dbPath })
  const [library] = librariesRepo.list(db)
  const scan = scansRepo.latest(db, library.id)

  const flat = itemsRepo.getByRelPath(db, scan.id, 'Books/Warbreaker [B003EZYDBO]')
  assert.equal(flat.proposedRelPath, 'Brandon Sanderson/Warbreaker [B003EZYDBO]')
  assert.equal(flat.structural, true)
  assert.equal(flat.approved, true, 'approvedPaths become item.approved')
  assert.deepEqual(flat.issues, [{ code: 'flat_books', label: 'No author folder', severity: 'error' }])
  assert.equal(flat.extra.notInAuthorFolder, true)

  const disc = itemsRepo.getByRelPath(db, scan.id, 'Will Wight/Cradle/Bloodline')
  assert.deepEqual(disc.extra, { multiDisc: true, discCount: 3 })
  assert.equal(disc.approved, false)
  db.close()
})

test('import: a hand edit lands on the item and never in the shared cache', async () => {
  const { db, userDataDir, dbPath } = fixture()
  await importLegacyJson(db, { userDataDir, dbPath })
  const [library] = librariesRepo.list(db)
  const scan = scansRepo.latest(db, library.id)

  const edited = itemsRepo.getByRelPath(db, scan.id, 'Brandon Sanderson/Reckoners/04 - Lux [B0979GG9T2]')
  assert.equal(edited.edited, true)
  assert.equal(edited.metadata.seriesName, 'Reckoners')
  assert.equal(edited.metadata.seriesPosition, '4')

  // The cache keeps what Audible actually said. Overwriting it with the hand
  // correction would hand the wrong answer to every other book that looks the
  // ASIN up.
  const cached = cacheRepo.get(db, 'audnexus', 'id', 'B0979GG9T2')
  assert.equal(cached.metadata.seriesName, 'Texas Reckoners series')
  assert.equal(cached.metadata.seriesPosition, '1')
  db.close()
})

test('import: fetchedAt is carried across, not reset to the import time', async () => {
  const { db, userDataDir, dbPath } = fixture()
  await importLegacyJson(db, { userDataDir, dbPath })

  assert.equal(cacheRepo.get(db, 'audnexus', 'id', 'B003EZYDBO').fetchedAt, OLD_FETCH)
  assert.equal(cacheRepo.get(db, 'audnexus', 'search', 'warbreaker|brandon sanderson').fetchedAt, OLD_FETCH)
  db.close()
})

test('import: a confirmed miss stays a miss, with its reason', async () => {
  const { db, userDataDir, dbPath } = fixture()
  await importLegacyJson(db, { userDataDir, dbPath })

  const miss = cacheRepo.get(db, 'audnexus', 'id', 'B000MISSING')
  assert.equal(miss.notFound, true)
  assert.equal(miss.metadata, null)
  assert.equal(miss.reason, 'book_not_found')
  db.close()
})

test('import: a session ASIN the cache never had is backfilled at the scan time', async () => {
  // Clearing the cache leaves session.json holding the only copy of those
  // lookups; this is what gets them back.
  const { db, userDataDir, dbPath } = fixture({ cache: { version: 1, byAsin: {}, bySearch: {} } })
  const result = await importLegacyJson(db, { userDataDir, dbPath })

  assert.equal(result.counts.cacheBackfilled, 1, 'only the un-edited book with metadata')
  const restored = cacheRepo.get(db, 'audnexus', 'id', 'B003EZYDBO')
  assert.equal(restored.metadata.title, 'Warbreaker')
  assert.equal(restored.fetchedAt, SCANNED_AT, 'stamped with the scan, not with now')
  assert.equal(cacheRepo.get(db, 'audnexus', 'id', 'B0979GG9T2'), null, 'the hand-edited book is not backfilled')
  db.close()
})

test('import: the source files are renamed, never deleted', async () => {
  const { db, userDataDir, dbPath } = fixture()
  await importLegacyJson(db, { userDataDir, dbPath })

  for (const name of ['settings.json', 'session.json', 'metadata-cache.json']) {
    assert.ok(!fs.existsSync(path.join(userDataDir, name)), `${name} is out of the way`)
    assert.ok(fs.existsSync(path.join(userDataDir, `${name}.migrated`)), `${name} is still readable`)
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userDataDir, 'session.json.migrated'), 'utf8')).total, 3)
  db.close()
})

test('import: a second launch imports nothing', async () => {
  const { db, userDataDir, dbPath } = fixture()
  await importLegacyJson(db, { userDataDir, dbPath })
  const second = await importLegacyJson(db, { userDataDir, dbPath })

  assert.equal(second.ran, false)
  assert.equal(second.reason, 'already-imported')
  assert.equal(librariesRepo.list(db).length, 1)
  db.close()
})

test('import: an import that fails part-way leaves no marker and no rows', async () => {
  // Two books at the same path violates item's UNIQUE (scan_id, rel_path).
  const broken = { ...SESSION, books: [...SESSION.books, book('Will Wight/Cradle/Bloodline')] }
  const { db, userDataDir, dbPath } = fixture({ session: broken })

  await assert.rejects(() => importLegacyJson(db, { userDataDir, dbPath }), /UNIQUE/i)

  assert.equal(settingsRepo.has(db, MARKER), false, 'no marker, so the next launch retries')
  assert.equal(librariesRepo.list(db).length, 0)
  assert.equal(cacheRepo.count(db), 0, 'the cache rows roll back with the rest')
  assert.ok(fs.existsSync(path.join(userDataDir, 'session.json')), 'the sources are left where they were')
  db.close()
})

test('import: a session recorded against a different root is left alone', async () => {
  const { db, userDataDir, dbPath } = fixture({ settings: { libraryPath: '/Volumes/Other/Books', region: 'uk' } })
  const result = await importLegacyJson(db, { userDataDir, dbPath })

  assert.equal(result.sessionSkipped, 'session belongs to a different library root')
  assert.ok(!result.imported.includes('session.json'))
  assert.ok(fs.existsSync(path.join(userDataDir, 'session.json')), 'still on disk, unrenamed')

  const [library] = librariesRepo.list(db)
  assert.equal(library.rootPath, '/Volumes/Other/Books')
  assert.equal(scansRepo.latest(db, library.id), null)
  assert.equal(cacheRepo.count(db), 4, 'the cache is not a per-library thing and still comes across')
  db.close()
})

test('import: a fresh install with no JSON files marks itself done', async () => {
  const { db, userDataDir, dbPath } = fixture({ settings: null, session: null, cache: null })
  const result = await importLegacyJson(db, { userDataDir, dbPath })

  assert.equal(result.ran, true)
  assert.deepEqual(result.imported, [])
  assert.equal(settingsRepo.has(db, MARKER), true)
  db.close()
})

test('import: a snapshot of the database is taken before anything is written', async () => {
  const { db, userDataDir, dbPath } = fixture()
  const result = await importLegacyJson(db, { userDataDir, dbPath })

  assert.equal(result.backup, `${dbPath}.pre-import`)
  assert.ok(fs.existsSync(result.backup))
  db.close()
})
