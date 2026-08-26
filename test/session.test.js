const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { open } = require('../src/main/db')
const session = require('../src/main/session')
const librariesRepo = require('../src/main/db/repo/libraries')
const scansRepo = require('../src/main/db/repo/scans')
const itemsRepo = require('../src/main/db/repo/items')
const cacheRepo = require('../src/main/db/repo/cache')

// session.js is where a database row becomes the object the renderer works in,
// and where "which library, which scan" is answered. The renderer no longer
// asks for the whole library, so what is pinned here is the shape of one item
// and the shape of the scan summary around it.

const ROOT = '/Volumes/CoyoteLake/Audiobooks'

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-session-'))
  return open(path.join(dir, 'snail-wrangler.db'))
}

function seeded(db, items = []) {
  const library = session.ensureLibrary(db, ROOT, { options: { region: 'us' } })
  const scanId = scansRepo.start(db, library.id, { status: 'done', discovered: items.length })
  itemsRepo.insertMany(db, { libraryId: library.id, scanId, items })
  return { library, scanId }
}

const item = (relPath, extra = {}) => ({
  relPath,
  name: relPath.split('/').pop(),
  depth: relPath.split('/').length - 1,
  kind: 'folder',
  classification: 'clean',
  pending: false,
  ...extra,
})

const books = (db, scanId, root = ROOT) =>
  itemsRepo.page(db, scanId, { filter: 'all', limit: 1000 }).items.map(i => session.toBook(root, i))

// --- settings ------------------------------------------------------------

test('session: global settings are the app\'s, and have defaults', () => {
  const db = fresh()
  assert.deepEqual(session.globalSettings(db), { theme: 'system', concurrency: 1 })

  session.saveGlobalSettings(db, { theme: 'dark' })
  assert.equal(session.globalSettings(db).theme, 'dark')
  assert.equal(session.globalSettings(db).concurrency, 1, 'the rest keep their defaults')
  db.close()
})

test('session: a key that is not a global setting is refused, not stored', () => {
  // The region and the root belong to a library. Letting them leak into the
  // global store is how a second library would inherit the first one's.
  const db = fresh()
  session.saveGlobalSettings(db, { region: 'uk', libraryPath: '/somewhere' })
  assert.deepEqual(session.globalSettings(db), { theme: 'system', concurrency: 1 })
  db.close()
})

test('session: the region belongs to the library, not to the app', () => {
  const db = fresh()
  const library = session.ensureLibrary(db, ROOT, { options: { region: 'uk' } })
  assert.equal(session.activeLibrary(db).options.region, 'uk')

  session.updateLibrary(db, library.id, { options: { region: 'de' } })
  assert.equal(session.activeLibrary(db).options.region, 'de')
  assert.equal(session.activeLibrary(db).rootPath, ROOT, 'untouched fields stay put')
  db.close()
})

test('session: changing the root makes a second library rather than overwriting the first', () => {
  const db = fresh()
  const first = session.ensureLibrary(db, ROOT)
  const second = session.ensureLibrary(db, '/Volumes/Other/Books')

  assert.notEqual(second.id, first.id)
  assert.equal(librariesRepo.list(db).length, 2)
  assert.equal(session.activeLibrary(db).id, second.id, 'the new one is the active one')

  assert.equal(session.ensureLibrary(db, ROOT).id, first.id, 'going back finds the original')
  db.close()
})

test('session: two libraries keep their own region', () => {
  const db = fresh()
  session.ensureLibrary(db, ROOT, { options: { region: 'us' } })
  const music = session.ensureLibrary(db, '/Volumes/Other/Books', { options: { region: 'de' } })

  assert.equal(session.libraryOr(db, music.id).options.region, 'de')
  assert.equal(session.listLibraries(db).find(l => l.rootPath === ROOT).options.region, 'us')
  db.close()
})

// --- scans ---------------------------------------------------------------

test('session: with no scan there is nothing to describe', () => {
  const db = fresh()
  session.ensureLibrary(db, ROOT)
  assert.equal(session.describeScan(db), null)
  db.close()
})

test('session: the scan summary keeps the shape the renderer reads', () => {
  const db = fresh()
  const { library, scanId } = seeded(db, [item('A/B')])
  scansRepo.update(db, scanId, { status: 'cancelled', analysed: 1, apiCalls: 4, apiErrors: 1 })

  const described = session.describeScan(db, library.id)
  assert.equal(described.scanId, scanId)
  assert.equal(described.libraryPath, ROOT)
  assert.equal(described.total, 1)
  assert.deepEqual(described.scan, {
    cancelled: true,
    enriching: false,
    analysed: 1,
    discovered: 1,
    apiCalls: 4,
    apiErrors: 1,
    completedAt: scansRepo.get(db, scanId).startedAt,
  })
  db.close()
})

test('session: describing a scan does not read its items', () => {
  // The whole point of the change: the summary is O(1) queries, not a copy of
  // the library.
  const db = fresh()
  const { library } = seeded(db, [item('A/B'), item('A/C')])
  const described = session.describeScan(db, library.id)
  assert.equal(described.total, 2)
  assert.equal(described.books, undefined)
  db.close()
})

test('session: a skipped folder is reported with a path the user can read', () => {
  const db = fresh()
  const { library, scanId } = seeded(db, [item('A/B')])
  scansRepo.addSkipped(db, scanId, [{ relativePath: 'Author/Empty', reason: 'no audio files' }])

  assert.deepEqual(session.describeScan(db, library.id).skipped, [
    { path: `${ROOT}/Author/Empty`, relativePath: 'Author/Empty', reason: 'no audio files' },
  ])
  db.close()
})

test('session: two libraries have their own current scan', () => {
  const db = fresh()
  const bookLib = session.ensureLibrary(db, ROOT)
  const bookScan = scansRepo.start(db, bookLib.id, { status: 'done' })
  const otherLib = session.ensureLibrary(db, '/Volumes/Other/Books')
  const otherScan = scansRepo.start(db, otherLib.id, { status: 'enriching' })

  assert.equal(session.describeScan(db, bookLib.id).scanId, bookScan)
  assert.equal(session.describeScan(db, otherLib.id).scanId, otherScan)
  assert.equal(session.describeScan(db).scanId, otherScan, 'with no id, the active library')
  db.close()
})

test('session: clearing a scan drops it but keeps the library and the cache', () => {
  const db = fresh()
  const { library } = seeded(db, [item('A/B')])
  cacheRepo.forProvider(db, 'audnexus').setById('B003EZYDBO', { metadata: { asin: 'B003EZYDBO' } })

  session.clearScans(db, library.id)

  assert.equal(session.describeScan(db, library.id), null)
  assert.equal(librariesRepo.get(db, library.id).rootPath, ROOT, 'the library survives')
  assert.equal(cacheRepo.count(db), 1, 'so does everything already paid for')
  db.close()
})

test('session: clearing one library\'s scan leaves the other library alone', () => {
  const db = fresh()
  const first = session.ensureLibrary(db, ROOT)
  scansRepo.start(db, first.id, { status: 'done' })
  const second = session.ensureLibrary(db, '/Volumes/Other/Books')
  scansRepo.start(db, second.id, { status: 'done' })

  session.clearScans(db, first.id)

  assert.equal(session.describeScan(db, first.id), null)
  assert.ok(session.describeScan(db, second.id), 'the other scan is untouched')
  db.close()
})

// --- item ↔ book ---------------------------------------------------------

test('session: absolute paths and segments are derived from the library root', () => {
  const db = fresh()
  const { scanId } = seeded(db, [item('Brandon Sanderson/The Stormlight Archive/1 - The Way of Kings [B003P2WO5E]', {
    externalId: 'B003P2WO5E',
    metadata: { asin: 'B003P2WO5E', title: 'The Way of Kings' },
    proposedRelPath: 'Brandon Sanderson/The Stormlight Archive/01 - The Way of Kings [B003P2WO5E]',
    diff: { changed: true, structural: false },
    cosmetic: true,
    confidence: 1,
  })])

  const [book] = books(db, scanId)
  assert.equal(book.path, `${ROOT}/Brandon Sanderson/The Stormlight Archive/1 - The Way of Kings [B003P2WO5E]`)
  assert.deepEqual(book.segments, ['Brandon Sanderson', 'The Stormlight Archive', '1 - The Way of Kings [B003P2WO5E]'])
  assert.equal(book.folderName, '1 - The Way of Kings [B003P2WO5E]')
  assert.equal(book.proposedPath, `${ROOT}/Brandon Sanderson/The Stormlight Archive/01 - The Way of Kings [B003P2WO5E]`)
  assert.equal(book.changed, true, 'changed comes from the stored diff')
  assert.equal(book.cosmetic, true)
  db.close()
})

test('session: asin is the one in the folder name, not the one metadata resolved to', () => {
  // They come apart: a folder with no Audible ID whose lookup succeeded by
  // title search is exactly what the `missing_asin` issue is about.
  const db = fresh()
  const { scanId } = seeded(db, [item('Brandon Sanderson/Warbreaker', {
    externalId: 'B003EZYDBO',
    metadata: { asin: 'B003EZYDBO', title: 'Warbreaker' },
  })])

  const [book] = books(db, scanId)
  assert.equal(book.asin, null, 'the folder name carries no Audible ID')
  assert.equal(book.metadata.asin, 'B003EZYDBO')
  db.close()
})

test('session: scan facts with no column of their own survive the round trip', () => {
  const db = fresh()
  const { scanId } = seeded(db, [
    item('Books/Loose Book', { extra: { notInAuthorFolder: true } }),
    item('Author/Disc Set', { extra: { multiDisc: true, discCount: 3 } }),
    item('Author/Plain Book'),
  ])

  const all = books(db, scanId)
  assert.equal(all.find(b => b.folderName === 'Loose Book').notInAuthorFolder, true)
  assert.equal(all.find(b => b.folderName === 'Disc Set').multiDisc, true)
  assert.equal(all.find(b => b.folderName === 'Disc Set').discCount, 3)
  assert.equal(all.find(b => b.folderName === 'Plain Book').multiDisc, undefined, 'no badge for an ordinary book')
  db.close()
})

test('session: a book carries its own approval, so a page needs nothing else', () => {
  const db = fresh()
  const { scanId } = seeded(db, [item('A/B'), item('A/C')])
  itemsRepo.setApproved(db, scanId, ['A/B'])

  const all = books(db, scanId)
  assert.equal(all.find(b => b.folderName === 'B').approved, true)
  assert.equal(all.find(b => b.folderName === 'C').approved, false)
  db.close()
})

test('session: a path from outside the library root has no relative form', () => {
  // The renderer hands back absolute paths. One that climbs out of the root is
  // refused rather than quietly resolved into something that does.
  assert.equal(session.relativeWithin(ROOT, `${ROOT}/Author/Book`), 'Author/Book')
  assert.equal(session.relativeWithin(ROOT, '/etc/passwd'), null)
  assert.equal(session.relativeWithin(ROOT, `${ROOT}/../elsewhere`), null)
  assert.equal(session.relativeWithin(ROOT, ROOT), null, 'the root itself is not an item')
})

test('session: a book round-trips back into a record unchanged', () => {
  const db = fresh()
  const { library, scanId } = seeded(db, [item('Books/Warbreaker [B003EZYDBO]', {
    externalId: 'B003EZYDBO',
    metadata: { asin: 'B003EZYDBO', title: 'Warbreaker' },
    proposedRelPath: 'Brandon Sanderson/Warbreaker [B003EZYDBO]',
    diff: { changed: true, structural: true },
    structural: true,
    confidence: 1,
    issues: [{ code: 'flat_books', severity: 'error', label: 'No author folder' }],
  })])

  const [book] = books(db, scanId)
  itemsRepo.enrichMany(db, scanId, [session.toRecord(book, { matchScore: 1 })])

  assert.deepEqual(books(db, scanId)[0], book)
  assert.equal(itemsRepo.getByRelPath(db, scanId, 'Books/Warbreaker [B003EZYDBO]').libraryId, library.id)
  db.close()
})
