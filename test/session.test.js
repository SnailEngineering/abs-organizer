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

// session.js composes the shape the renderer has always been handed — one
// library, its latest scan, every item — out of the tables. These cases pin
// that shape, because the renderer is unchanged and has to keep working.

const ROOT = '/Volumes/CoyoteLake/Audiobooks'

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-session-'))
  return open(path.join(dir, 'snail-wrangler.db'))
}

function seeded(db, items = []) {
  const library = session.ensureLibrary(db, ROOT, { region: 'us' })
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

test('session: settings come from the active library, with defaults when there is none', () => {
  const db = fresh()
  assert.deepEqual(session.readSettings(db), {
    libraryPath: session.DEFAULT_LIBRARY_PATH,
    region: session.DEFAULT_REGION,
  })

  session.saveSettings(db, { libraryPath: ROOT, region: 'uk' })
  assert.deepEqual(session.readSettings(db), { libraryPath: ROOT, region: 'uk' })
  db.close()
})

test('session: changing the root makes a second library rather than overwriting the first', () => {
  const db = fresh()
  session.saveSettings(db, { libraryPath: ROOT, region: 'us' })
  session.saveSettings(db, { libraryPath: '/Volumes/Other/Books', region: 'us' })

  assert.equal(librariesRepo.list(db).length, 2)
  assert.equal(session.activeLibrary(db).rootPath, '/Volumes/Other/Books')
  assert.equal(session.readSettings(db).libraryPath, '/Volumes/Other/Books')
  db.close()
})

test('session: changing only the region leaves the library where it is', () => {
  const db = fresh()
  session.saveSettings(db, { libraryPath: ROOT, region: 'us' })
  session.saveSettings(db, { libraryPath: ROOT, region: 'de' })

  assert.equal(librariesRepo.list(db).length, 1)
  assert.equal(session.readSettings(db).region, 'de')
  db.close()
})

test('session: with no scan there is no session at all', () => {
  const db = fresh()
  session.ensureLibrary(db, ROOT)
  assert.equal(session.readSession(db), null)
  db.close()
})

test('session: absolute paths and segments are derived from the library root', () => {
  const db = fresh()
  seeded(db, [item('Brandon Sanderson/The Stormlight Archive/1 - The Way of Kings [B003P2WO5E]', {
    externalId: 'B003P2WO5E',
    metadata: { asin: 'B003P2WO5E', title: 'The Way of Kings' },
    proposedRelPath: 'Brandon Sanderson/The Stormlight Archive/01 - The Way of Kings [B003P2WO5E]',
    diff: { changed: true, structural: false },
    cosmetic: true,
    confidence: 1,
  })])

  const [book] = session.readSession(db).books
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
  seeded(db, [item('Brandon Sanderson/Warbreaker', {
    externalId: 'B003EZYDBO',
    metadata: { asin: 'B003EZYDBO', title: 'Warbreaker' },
  })])

  const [book] = session.readSession(db).books
  assert.equal(book.asin, null, 'the folder name carries no Audible ID')
  assert.equal(book.metadata.asin, 'B003EZYDBO')
  db.close()
})

test('session: scan facts with no column of their own survive the round trip', () => {
  const db = fresh()
  seeded(db, [
    item('Books/Loose Book', { extra: { notInAuthorFolder: true } }),
    item('Author/Disc Set', { extra: { multiDisc: true, discCount: 3 } }),
    item('Author/Plain Book'),
  ])

  const books = session.readSession(db).books
  assert.equal(books.find(b => b.folderName === 'Loose Book').notInAuthorFolder, true)
  assert.equal(books.find(b => b.folderName === 'Disc Set').multiDisc, true)
  assert.equal(books.find(b => b.folderName === 'Disc Set').discCount, 3)
  assert.equal(books.find(b => b.folderName === 'Plain Book').multiDisc, undefined, 'no badge for an ordinary book')
  db.close()
})

test('session: the scan summary keeps the shape the renderer reads', () => {
  const db = fresh()
  const { library, scanId } = seeded(db, [item('A/B')])
  scansRepo.update(db, scanId, { status: 'cancelled', analysed: 1, apiCalls: 4, apiErrors: 1 })

  const { scan } = session.readSession(db)
  assert.deepEqual(scan, {
    cancelled: true,
    enriching: false,
    analysed: 1,
    discovered: 1,
    apiCalls: 4,
    apiErrors: 1,
    completedAt: scansRepo.get(db, scanId).startedAt,
  })
  assert.equal(library.rootPath, ROOT)
  db.close()
})

test('session: approvals arrive absolute and are stored relative', () => {
  const db = fresh()
  seeded(db, [item('A/B'), item('A/C')])

  session.saveApproved(db, [`${ROOT}/A/B`])
  assert.deepEqual(session.readSession(db).approvedPaths, [`${ROOT}/A/B`])
  db.close()
})

test('session: an approval from outside the library root is dropped, not stored', () => {
  const db = fresh()
  const { scanId } = seeded(db, [item('A/B')])

  session.saveApproved(db, ['/etc/passwd', `${ROOT}/../elsewhere`, `${ROOT}/A/B`])
  assert.deepEqual(itemsRepo.listApproved(db, scanId), ['A/B'])
  db.close()
})

test('session: clearing the session drops the scan but keeps the library and the cache', () => {
  const db = fresh()
  const { library } = seeded(db, [item('A/B')])
  cacheRepo.forProvider(db, 'audnexus').setById('B003EZYDBO', { metadata: { asin: 'B003EZYDBO' } })

  session.clearSession(db)

  assert.equal(session.readSession(db), null)
  assert.equal(librariesRepo.get(db, library.id).rootPath, ROOT, 'the library survives')
  assert.equal(cacheRepo.count(db), 1, 'so does everything already paid for')
  db.close()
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

  const [book] = session.readSession(db).books
  const record = session.toRecord(book, { matchScore: 1 })
  itemsRepo.enrichMany(db, scanId, [record])

  const again = session.readSession(db).books[0]
  assert.deepEqual(again, book)
  assert.equal(itemsRepo.getByRelPath(db, scanId, 'Books/Warbreaker [B003EZYDBO]').libraryId, library.id)
  db.close()
})
