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
const audiobooks = require('../src/main/media/audiobooks')

// session.js is where a database row becomes the object the renderer works in,
// and where "which library, which scan" is answered. The renderer no longer
// asks for the whole library, so what is pinned here is the shape of one item
// and the shape of the scan summary around it.

const ROOT = '/Volumes/CoyoteLake/Audiobooks'

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-session-'))
  return open(path.join(dir, 'snail-wrangler.db'))
}

// `startedAt` defaults to now. Pin it in any test that compares one scan's age
// against another's: a fixed timestamp meant as "newer" stops being newer the
// moment the wall clock passes it.
function seeded(db, items = [], { startedAt } = {}) {
  const library = session.ensureLibrary(db, ROOT, { options: { region: 'us' } })
  const scanId = scansRepo.start(db, library.id, { status: 'done', discovered: items.length, ...(startedAt ? { startedAt } : {}) })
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

// The type is what tells `toBook` that an Audible ID can be read off a folder
// name; without one it returns the generic shape and nothing more.
const books = (db, scanId, root = ROOT) =>
  itemsRepo.page(db, scanId, { filter: 'all', limit: 1000 }).items
    .map(i => session.toItem(root, i, audiobooks))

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

test('session: an item carries its own approval, so a page needs nothing else', () => {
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

test('session: an item round-trips back into a record unchanged', () => {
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

// --- the home screen -----------------------------------------------------

test('session: a library with no scan yet still gets a card', () => {
  const db = fresh()
  session.addLibrary(db, { mediaType: 'audiobooks', rootPath: ROOT, name: 'Audiobooks' })

  const [card] = session.libraryCards(db)
  assert.equal(card.name, 'Audiobooks')
  assert.equal(card.type.id, 'audiobooks')
  assert.equal(card.scanId, null)
  assert.deepEqual(
    { items: card.metrics.items, issues: card.metrics.issues, lastScannedAt: card.metrics.lastScannedAt },
    { items: 0, issues: 0, lastScannedAt: null }
  )
  assert.equal(card.state.id, 'never_scanned')
  db.close()
})

test('session: a card counts items and the items that have something wrong', () => {
  const db = fresh()
  const { scanId } = seeded(db, [
    item('Brandon Sanderson/Warbreaker [B003EZYDBO]'),
    item('Books/Galaxy in Flames [B076B516QM]', {
      issues: [{ code: 'flat_books', severity: 'error', label: 'No author folder' }],
    }),
    item('Books/Know No Fear [B076B2VQQH]', {
      // Two issues on one item is still one item needing attention — the card
      // counts books to look at, not problems.
      issues: [
        { code: 'flat_books', severity: 'error', label: 'No author folder' },
        { code: 'missing_asin', severity: 'warning', label: 'No ASIN' },
      ],
    }),
  ])
  scansRepo.update(db, scanId, { status: 'done', finishedAt: '2026-08-26T19:19:00.000Z' })

  const [card] = session.libraryCards(db)
  assert.equal(card.scanId, scanId)
  assert.equal(card.metrics.items, 3)
  assert.equal(card.metrics.issues, 2)
  assert.equal(card.metrics.lastScannedAt, '2026-08-26T19:19:00.000Z')
  assert.equal(card.state.id, 'needs_attention')
  db.close()
})

test('session: the card reads the newest scan, not the first', () => {
  const db = fresh()
  const { library } = seeded(db, [item('Old/Book')], { startedAt: '2020-01-01T00:00:00.000Z' })
  const newer = scansRepo.start(db, library.id, { startedAt: '2026-08-26T20:00:00.000Z', status: 'done' })
  itemsRepo.insertMany(db, {
    libraryId: library.id,
    scanId: newer,
    items: [item('New/One'), item('New/Two')],
  })

  const [card] = session.libraryCards(db)
  assert.equal(card.scanId, newer)
  assert.equal(card.metrics.items, 2)
  db.close()
})

test('session: a scan in flight is asked for, not read back out of the row', () => {
  // A crash mid-scan leaves the row saying `enriching` forever; the truthful
  // answer lives in the main process, so the card takes it as an argument.
  const db = fresh()
  const { library } = seeded(db, [item('Author/Book')])

  assert.equal(session.libraryCards(db)[0].state.id, 'clean')
  assert.equal(session.libraryCards(db, { isScanning: id => id === library.id })[0].state.id, 'scanning')
  db.close()
})

test('session: the fourth metric is the type-specific one, and only when it can be answered', () => {
  const db = fresh()
  seeded(db, [item('Author/Book')])
  cacheRepo.forProvider(db, 'audnexus').setById('B003EZYDBO', { metadata: { asin: 'B003EZYDBO' } })

  const [card] = session.libraryCards(db)
  assert.equal(card.type.metric.id, 'cachedLookups')
  assert.equal(card.metrics.extra, 1)

  // The count is per provider, so a second library's empty cache is a zero of
  // its own rather than the audiobook one showing through.
  session.addLibrary(db, { mediaType: 'music', rootPath: '/Volumes/CoyoteLake/Music' })
  const music = session.libraryCards(db).find(c => c.type.id === 'music')
  assert.equal(music.type.metric.id, 'cachedLookups')
  assert.equal(music.metrics.extra, 0)
  db.close()
})

test('session: adding a library that is already there opens it instead of forking one', () => {
  const db = fresh()
  const first = session.addLibrary(db, { mediaType: 'audiobooks', rootPath: ROOT, name: 'Audiobooks' })
  assert.equal(first.created, true)

  const again = session.addLibrary(db, { mediaType: 'audiobooks', rootPath: ROOT, name: 'Something else' })
  assert.equal(again.created, false)
  assert.equal(again.library.id, first.library.id)
  assert.equal(again.library.name, 'Audiobooks', 'the existing library keeps its name')
  assert.equal(session.listLibraries(db).length, 1)
  db.close()
})

test('session: one root can hold two libraries of different types', () => {
  const db = fresh()
  const shared = '/Volumes/CoyoteLake/Media'
  session.addLibrary(db, { mediaType: 'movies', rootPath: shared })
  const tv = session.addLibrary(db, { mediaType: 'tv', rootPath: shared })

  assert.equal(tv.created, true)
  assert.equal(session.listLibraries(db).length, 2)
  db.close()
})

test('session: a library with no name given is named after its type', () => {
  const db = fresh()
  const { library } = session.addLibrary(db, { mediaType: 'music', rootPath: '/Volumes/CoyoteLake/Music', name: '  ' })
  assert.equal(library.name, 'Music')
  db.close()
})

test('session: a new library starts with its type\'s declared defaults', () => {
  const db = fresh()
  const plain = session.addLibrary(db, { mediaType: 'audiobooks', rootPath: ROOT })
  assert.equal(plain.library.options.region, 'us')

  const chosen = session.addLibrary(db, {
    mediaType: 'audiobooks', rootPath: '/Volumes/CoyoteLake/UK Books', options: { region: 'uk' },
  })
  assert.equal(chosen.library.options.region, 'uk', 'what the flow was told wins over the default')
  db.close()
})

test('session: an unknown media type is refused rather than stored', () => {
  const db = fresh()
  assert.throws(() => session.addLibrary(db, { mediaType: 'vhs', rootPath: '/tmp/vhs' }), /unknown media type/)
  assert.equal(session.listLibraries(db).length, 0)
  db.close()
})

test('session: removing a library takes its scan with it and hands over the active slot', () => {
  const db = fresh()
  const { library, scanId } = seeded(db, [item('Author/Book')])
  const other = session.addLibrary(db, { mediaType: 'movies', rootPath: '/Volumes/CoyoteLake/Movies' })
  session.setActive(db, library.id)

  assert.equal(session.removeLibrary(db, library.id), true)
  assert.equal(librariesRepo.get(db, library.id), null)
  assert.equal(scansRepo.get(db, scanId), null, 'the scan cascades')
  assert.equal(session.activeLibrary(db).id, other.library.id, 'something else becomes active')
  assert.equal(session.removeLibrary(db, library.id), false, 'removing it again is a no-op')
  db.close()
})

test('session: removing the last library leaves no active one pointing at nothing', () => {
  const db = fresh()
  const { library } = seeded(db, [item('Author/Book')])
  session.removeLibrary(db, library.id)
  assert.equal(session.activeLibrary(db), null)
  db.close()
})

test('session: the media type list is what the add flow chooses from', () => {
  const types = session.mediaTypeList()
  assert.deepEqual(types.map(t => t.id), ['audiobooks', 'movies', 'tv', 'music'])
  assert.equal(types.filter(t => t.status === 'ready').map(t => t.id).join(), 'audiobooks,movies,tv,music')
})

// --- rebuilding an item from its row --------------------------------------

test('session: what the scan worked out survives a round trip through the row', () => {
  // An episode called "03.mkv" takes its season from the folder holding it,
  // not from its own name. Reading the row back through the name alone lost
  // both the season and the episode, so the edit drawer and the layout preview
  // re-proposed it into a season it was never in.
  const tv = require('../src/main/media/tv')
  const item = session.toItem('/lib', {
    relPath: path.join('The Bear', 'Season 02', '03.mkv'),
    name: '03.mkv',
    kind: 'file',
    depth: 2,
    extra: { show: 'The Bear', seasonFolder: 'Season 02', season: 2, episodes: [3] },
  }, tv)

  assert.equal(item.season, 2, 'the folder said so, and the scan kept it')
  assert.deepEqual(item.episodes, [3])
  assert.equal(item.show, 'The Bear')
})

test('session: a media type cannot overwrite the core\'s own fields', () => {
  // `kind` decides which preflight guard applies and which executor path runs.
  // It is not a type's to change from inside `extra`.
  const item = session.toItem('/lib', {
    relPath: 'Book', name: 'Book', kind: 'folder', depth: 0,
    extra: { kind: 'file', path: '/etc/passwd', relativePath: '../..' },
  }, audiobooks)

  assert.equal(item.kind, 'folder')
  assert.equal(item.path, path.join('/lib', 'Book'))
  assert.equal(item.relativePath, 'Book')
})
