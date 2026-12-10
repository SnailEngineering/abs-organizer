const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// ipc.js is the only place several guards live — the check that stops a
// mistyped or unmounted folder becoming an empty library, and the one that
// stops a media type with no scanner behind it being scanned anyway. Neither
// has anywhere else to be tested, so Electron is stubbed and the handlers are
// registered into a map and called directly.

const handlers = new Map()
const windows = []

const electronStub = {
  ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
  },
  nativeTheme: { shouldUseDarkColors: true, on: () => {} },
}

const realLoad = Module._load
Module._load = function (request, ...rest) {
  return request === 'electron' ? electronStub : realLoad.call(this, request, ...rest)
}
const { registerHandlers } = require('../src/main/ipc')
const { open } = require('../src/main/db')
const session = require('../src/main/session')
Module._load = realLoad

function fakeWindow() {
  const win = {
    background: '#0f0f1a',
    sent: [],
    isDestroyed: () => false,
    setBackgroundColor: colour => { win.background = colour },
    webContents: { send: (channel, data) => win.sent.push([channel, data]) },
  }
  windows.push(win)
  return win
}

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-ipc-'))
  const db = open(path.join(dir, 'snail-wrangler.db'))
  const win = fakeWindow()
  handlers.clear()
  registerHandlers(win, db)
  // Async on purpose: ipcMain turns a handler's synchronous throw into a
  // rejected invoke, and the renderer only ever sees the promise.
  const invoke = async (channel, ...args) => handlers.get(channel)({}, ...args)
  return { db, dir, win, invoke }
}

const tempDir = name => fs.mkdtempSync(path.join(os.tmpdir(), `sw-${name}-`))

// --- the folder a library is about to be pointed at ----------------------

test('ipc: a folder that is not there is refused, and says why', async () => {
  const { db, invoke } = harness()
  const check = await invoke('libraries:inspect-root', '/Volumes/NotMounted/Audiobooks', 'audiobooks')
  assert.equal(check.ok, false)
  assert.match(check.reason, /doesn't exist/)
  assert.match(check.reason, /mounted/, 'the usual cause is worth naming')
  db.close()
})

test('ipc: a file is not a library root', async () => {
  const { db, invoke } = harness()
  const file = path.join(tempDir('file'), 'books.txt')
  fs.writeFileSync(file, 'not a folder')

  const check = await invoke('libraries:inspect-root', file, 'audiobooks')
  assert.equal(check.ok, false)
  assert.match(check.reason, /not a folder/)
  db.close()
})

test('ipc: an empty path is refused rather than resolved to somewhere', async () => {
  const { db, invoke } = harness()
  assert.equal((await invoke('libraries:inspect-root', '   ', 'audiobooks')).ok, false)
  assert.equal((await invoke('libraries:inspect-root', null, 'audiobooks')).ok, false)
  db.close()
})

test('ipc: a root that is already this kind of library is reported, not refused', async () => {
  const { db, invoke } = harness()
  const root = tempDir('root')
  await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root, name: 'Audiobooks' })

  const check = await invoke('libraries:inspect-root', root, 'audiobooks')
  assert.equal(check.ok, true, 'adding it again opens it — that is not an error')
  assert.equal(check.existing.name, 'Audiobooks')
  db.close()
})

test('ipc: a root shared with another media type is a note, not a conflict', async () => {
  const { db, invoke } = harness()
  const root = tempDir('shared')
  await invoke('libraries:add', { mediaType: 'movies', rootPath: root, name: 'Movies' })

  const check = await invoke('libraries:inspect-root', root, 'tv')
  assert.equal(check.ok, true)
  assert.equal(check.existing, null)
  assert.deepEqual(check.alsoHere.map(l => l.name), ['Movies'])
  db.close()
})

// --- adding ---------------------------------------------------------------

test('ipc: adding a library re-checks the folder rather than trusting the flow', async () => {
  // The renderer checked it a step earlier; the NAS can go away in between,
  // and this is the call that actually writes a row.
  const { db, invoke } = harness()
  await assert.rejects(
    () => invoke('libraries:add', { mediaType: 'audiobooks', rootPath: '/Volumes/Gone/Books' }),
    /doesn't exist/
  )
  assert.equal(session.listLibraries(db).length, 0)
  db.close()
})

test('ipc: a library added from the flow comes back as a card', async () => {
  const { db, invoke } = harness()
  const root = tempDir('cards')
  const { library, created } = await invoke('libraries:add', {
    mediaType: 'audiobooks', rootPath: root, name: 'My Books', options: { region: 'uk' },
  })
  assert.equal(created, true)

  const [card] = await invoke('libraries:cards')
  assert.equal(card.id, library.id)
  assert.equal(card.name, 'My Books')
  assert.equal(card.options.region, 'uk')
  assert.equal(card.state.id, 'never_scanned')
  assert.equal(card.type.status, 'ready')
  db.close()
})

test('ipc: every media type the add flow offers can actually scan', async () => {
  const { db, invoke } = harness()
  const types = await invoke('media:types')
  assert.deepEqual(types.map(t => t.id), ['audiobooks', 'movies', 'tv', 'music'])
  assert.deepEqual(types.filter(t => t.status !== 'ready').map(t => t.id), [])
  db.close()
})

// --- guards ---------------------------------------------------------------

test('ipc: a library of a type this build has never heard of cannot be scanned', async () => {
  // Every type in the registry ships now, so the way to reach this guard is a
  // library row written by another build — or a hand-edited database. It is
  // refused up front rather than crashing partway through a walk.
  const { db, invoke } = harness()
  const root = tempDir('vhs')
  const librariesRepo = require('../src/main/db/repo/libraries')
  const library = librariesRepo.ensure(db, {
    mediaType: 'vhs', name: 'Tapes', rootPath: root, options: {},
  })

  await assert.rejects(() => invoke('library:scan', library.id), /unknown media type/)
  db.close()
})

test('ipc: scanning nothing is an error, not a scan of somewhere else', async () => {
  const { db, invoke } = harness()
  await assert.rejects(() => invoke('library:scan', 999), /no library to scan/)
  db.close()
})

test('ipc: removing a library forgets it and leaves the folder alone', async () => {
  const { db, invoke } = harness()
  const root = tempDir('remove')
  fs.mkdirSync(path.join(root, 'Brandon Sanderson'))
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root })

  assert.equal(await invoke('libraries:remove', library.id), true)
  assert.deepEqual(await invoke('libraries:cards'), [])
  assert.ok(fs.existsSync(path.join(root, 'Brandon Sanderson')), 'nothing on disk was touched')
  db.close()
})

// --- per-library plumbing -------------------------------------------------

test('ipc: the cache a library clears is its own provider\'s', async () => {
  const { db, invoke } = harness()
  const cacheRepo = require('../src/main/db/repo/cache')
  cacheRepo.forProvider(db, 'audnexus').setById('B003EZYDBO', { metadata: { asin: 'B003EZYDBO' } })
  cacheRepo.forProvider(db, 'tmdb').setById('603', { metadata: { id: 603 } })

  const books = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: tempDir('a') })
  const movies = await invoke('libraries:add', { mediaType: 'movies', rootPath: tempDir('m') })

  assert.equal((await invoke('cache:stats', books.library.id)).asinHits, 1)
  await invoke('cache:clear', books.library.id)

  assert.equal((await invoke('cache:stats', books.library.id)).asinHits, 0)
  assert.equal((await invoke('cache:stats', movies.library.id)).asinHits, 1, "another type's lookups survive")
  db.close()
})

test('ipc: a library that is gone has an empty cache, and clearing it clears nothing', async () => {
  const { db, invoke } = harness()
  const cacheRepo = require('../src/main/db/repo/cache')
  cacheRepo.forProvider(db, 'tmdb').setById('603', { metadata: { id: 603 } })

  assert.deepEqual(await invoke('cache:stats', 9999), { asinHits: 0, asinMisses: 0, searchHits: 0, searchMisses: 0 })
  assert.equal(await invoke('cache:clear', 9999), true)
  assert.equal(cacheRepo.count(db, 'tmdb'), 1, "no other provider's cache is touched")
  db.close()
})

test('ipc: changing the theme moves the window background with it', async () => {
  const { db, win, invoke } = harness()
  assert.equal((await invoke('settings:set', { theme: 'light' })).theme, 'light')
  assert.equal(win.background, '#f7f7fb')

  await invoke('settings:set', { theme: 'dark' })
  assert.equal(win.background, '#0f0f1a')
  db.close()
})

// --- the whole way through ------------------------------------------------

test('ipc: a library can be added, scanned, approved and executed end to end', async () => {
  // Phase 3's "done when", offline: every lookup is seeded into the cache, so
  // the scan resolves without a request and the executor moves real folders in
  // a temp fixture — never a real library.
  const { db, invoke } = harness()
  const cacheRepo = require('../src/main/db/repo/cache')
  const cache = cacheRepo.forProvider(db, 'audnexus')

  const root = tempDir('e2e')
  const flat = path.join(root, 'Books')
  fs.mkdirSync(path.join(flat, 'Warbreaker [B003EZYDBO]'), { recursive: true })
  fs.writeFileSync(path.join(flat, 'Warbreaker [B003EZYDBO]', '01.m4b'), 'audio')

  cache.setById('B003EZYDBO', {
    metadata: {
      asin: 'B003EZYDBO',
      title: 'Warbreaker',
      authors: ['Brandon Sanderson'],
      seriesName: null,
      seriesPosition: null,
      coverUrl: null,
    },
  })

  const { library } = await invoke('libraries:add', {
    mediaType: 'audiobooks', rootPath: root, name: 'Audiobooks',
  })

  const scan = await invoke('library:scan', library.id)
  assert.equal(scan.total, 1)

  // Enrichment runs behind the scan rather than inside it, so wait for the
  // proposal to land the way the renderer does — on the item, not on a clock.
  const scanId = scan.scanId
  let book = null
  for (let i = 0; i < 200 && !book?.proposedRelativePath; i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
    book = (await invoke('items:page', scanId, { filter: 'all' })).items[0]
  }

  assert.equal(book.metadata.title, 'Warbreaker')
  assert.equal(book.proposedRelativePath, path.join('Brandon Sanderson', 'Warbreaker [B003EZYDBO]'))

  const card = (await invoke('libraries:cards')).find(c => c.id === library.id)
  assert.equal(card.metrics.items, 1)
  assert.equal(card.state.id, 'needs_attention', 'a book with no author folder is something to look at')

  assert.equal(await invoke('items:approve', scanId, book.path, true), true)
  const approved = await invoke('items:approved', scanId)
  assert.equal(approved.length, 1)

  const { results } = await invoke('proposals:execute', { scanId, approved })
  assert.deepEqual(results.map(r => r.status), ['moved'])

  assert.ok(fs.existsSync(path.join(root, 'Brandon Sanderson', 'Warbreaker [B003EZYDBO]', '01.m4b')))
  assert.ok(!fs.existsSync(path.join(flat, 'Warbreaker [B003EZYDBO]')))
  assert.ok(fs.existsSync(path.join(root, 'moves.log')), 'the journal is written next to the library')

  const after = (await invoke('libraries:cards')).find(c => c.id === library.id)
  assert.equal(after.metrics.issues, 0, 'the scan walked forward with the disk')
  assert.equal(after.state.id, 'clean')
  db.close()
})

// --- a second media type, all the way through -----------------------------

// Every lookup is seeded into the cache, so the scan resolves without a
// request and the executor moves real folders in a temp fixture.
function seedTmdb(db) {
  const cache = require('../src/main/db/repo/cache').forProvider(db, 'tmdb')
  const film = (tmdbId, imdbId, title, year) => ({
    tmdbId, imdbId, title, originalTitle: title, year,
    releaseDate: `${year}-01-01`, directors: ['Someone'], coverUrl: null, source: 'tmdb',
  })
  cache.setBySearch('Inception', '2010', { metadata: film('27205', 'tt1375666', 'Inception', '2010'), matchScore: 1 })
  cache.setBySearch('The Matrix', '1999', { metadata: film('603', 'tt0133093', 'The Matrix', '1999'), matchScore: 1 })
  return cache
}

async function movieLibrary(invoke, db, { tree, layout, options = {} } = {}) {
  seedTmdb(db)
  const root = tempDir('films')
  for (const rel of tree) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, 'video')
  }

  const { library } = await invoke('libraries:add', {
    mediaType: 'movies', rootPath: root, name: 'Films',
    options: { tmdbApiKey: 'seeded', ...options },
  })
  if (layout) await invoke('libraries:update', library.id, { layout })

  const { scanId } = await invoke('library:scan', library.id)
  let items = []
  for (let i = 0; i < 400; i++) {
    items = (await invoke('items:page', scanId, { filter: 'all' })).items
    if (items.length > 0 && items.every(m => !m.pending)) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return { library, scanId, root, items, byTitle: t => items.find(m => m.metadata?.title === t) }
}

test('ipc: a movie library can be added, scanned, approved and executed end to end', async () => {
  // Phase 6's "done when": a second media type through the same scanner, diff,
  // preflight, executor and journal, none of which were changed for it.
  const { db, invoke } = harness()
  const { scanId, root, items, byTitle } = await movieLibrary(invoke, db, {
    tree: [
      'Inception.2010.1080p.BluRay.x264-SPARKS/inception.mkv',
      path.join('Action', 'The Matrix (1999)', 'matrix.mkv'),
    ],
  })

  assert.equal(items.length, 2)
  assert.equal(byTitle('Inception').proposedRelativePath, 'Inception (2010)',
    'a scene release is proposed as Title (Year)')
  assert.equal(byTitle('The Matrix').proposedRelativePath, 'The Matrix (1999)',
    'and a film on a genre shelf comes back to the root')

  const approved = await invoke('items:approved', scanId)
  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  const { results } = await invoke('proposals:execute', {
    scanId, approved: await invoke('items:approved', scanId),
  })

  assert.deepEqual(results.map(r => r.status).sort(), ['moved', 'moved'])
  assert.ok(fs.existsSync(path.join(root, 'Inception (2010)', 'inception.mkv')))
  assert.ok(fs.existsSync(path.join(root, 'The Matrix (1999)', 'matrix.mkv')))
  assert.ok(fs.existsSync(path.join(root, 'moves.log')), 'the journal is written next to the library')
  assert.equal(approved.length, 0, 'nothing was approved before the bulk action')
  db.close()
})

test('ipc: a film on a shelf is reported as being on one', async () => {
  const { db, invoke } = harness()
  const { byTitle } = await movieLibrary(invoke, db, {
    tree: [path.join('Action', 'The Matrix (1999)', 'matrix.mkv')],
  })

  const film = byTitle('The Matrix')
  assert.ok(film.issues.some(i => i.code === 'shelved'), 'the issue says where it is')
  assert.equal(film.diff.location, true, 'and the diff says the move fixes it')
  assert.equal(film.structural, true, 'being in the wrong place is never cosmetic')
  db.close()
})

test('ipc: a movie library uses its own layout presets', async () => {
  const { db, invoke } = harness()
  const { byTitle } = await movieLibrary(invoke, db, {
    tree: ['Inception.2010.1080p.BluRay.x264-SPARKS/inception.mkv'],
    layout: 'plex-imdb',
  })
  assert.equal(byTitle('Inception').proposedRelativePath, 'Inception (2010) {imdb-tt1375666}')
  db.close()
})

test('ipc: a flat library becomes fixable once the setting is switched on', async () => {
  // Phase 7's "done when", end to end: file renames work, are journalled, and
  // are undoable. Off by default, because fixing one moves files.
  const { db, invoke } = harness()
  const { library, scanId, root, byTitle } = await movieLibrary(invoke, db, {
    tree: ['Inception.2010.1080p.mkv', 'Inception.2010.1080p.en.srt', 'Inception.2010.1080p.nfo'],
    options: { foldFlatFiles: true },
  })

  const film = byTitle('Inception')
  assert.equal(film.kind, 'file')
  assert.equal(film.proposedRelativePath, path.join('Inception (2010)', 'Inception (2010).mkv'))
  assert.ok(film.issues.some(i => i.code === 'no_folder'))
  assert.deepEqual(film.sidecars, ['Inception.2010.1080p.en.srt', 'Inception.2010.1080p.nfo'])

  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  const { results } = await invoke('proposals:execute', {
    scanId, approved: await invoke('items:approved', scanId),
  })
  assert.deepEqual(results.map(r => r.status), ['moved'])

  // The film, its subtitles and its .nfo all went, and all were renamed.
  assert.deepEqual(fs.readdirSync(path.join(root, 'Inception (2010)')).sort(), [
    'Inception (2010).en.srt', 'Inception (2010).mkv', 'Inception (2010).nfo',
  ])
  assert.deepEqual(fs.readdirSync(root).sort(), ['Inception (2010)', 'moves.log'])

  // And every one of them can be put back.
  const [batch] = await invoke('history:list', library.id)
  const undone = await invoke('history:undo', library.id, batch.batchId)
  assert.deepEqual(undone.map(r => r.status), ['undone'])
  assert.deepEqual(fs.readdirSync(root).sort(), [
    'Inception.2010.1080p.en.srt', 'Inception.2010.1080p.mkv', 'Inception.2010.1080p.nfo', 'moves.log',
  ])
  db.close()
})

test('ipc: an audiobook library can never be handed a file operation', async () => {
  // Phase 7's "provably impossible", at the handler that actually executes.
  // AudioBookshelf re-identifies moved folders by content hash.
  const { db, invoke } = harness()
  const cacheRepo = require('../src/main/db/repo/cache')
  const root = tempDir('nofiles')
  fs.mkdirSync(path.join(root, 'Books', 'Warbreaker [B003EZYDBO]'), { recursive: true })
  fs.writeFileSync(path.join(root, 'Books', 'Warbreaker [B003EZYDBO]', '01.m4b'), 'audio')
  cacheRepo.forProvider(db, 'audnexus').setById('B003EZYDBO', {
    metadata: {
      asin: 'B003EZYDBO', title: 'Warbreaker', authors: ['Brandon Sanderson'],
      seriesName: null, seriesPosition: null, coverUrl: null,
    },
  })

  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root })
  const { scanId } = await invoke('library:scan', library.id)
  let book = null
  for (let i = 0; i < 300 && !book?.proposedRelativePath; i++) {
    await new Promise(r => setTimeout(r, 10))
    book = (await invoke('items:page', scanId, { filter: 'all' })).items[0]
  }

  assert.equal(book.kind, 'folder', 'the scan never produced a file item')
  await invoke('items:approve', scanId, book.path, true)

  // Even claiming otherwise gets nowhere: preflight reads the kind the scan
  // recorded, not the one the caller sent.
  const { results } = await invoke('proposals:execute', {
    scanId,
    approved: [{ ...book, kind: 'file' }],
  })
  assert.deepEqual(results.map(r => r.status), ['moved'])
  assert.ok(fs.existsSync(path.join(root, 'Brandon Sanderson', 'Warbreaker [B003EZYDBO]', '01.m4b')),
    'it moved the folder, as a folder')
  db.close()
})

test('ipc: a folder\'s own id wins a rescan, even over a stale wrong match', async () => {
  // The regression this guards: an item once matched wrongly by title search
  // — its id lookup missed, or predated the numeric-id form being extracted
  // at all — stayed wrong on every rescan after, because carrying an
  // unmoved item forward by its relative path skipped re-identifying it
  // entirely. Two real audiobooks can share a title exactly ("Honourbound"
  // by Helen Harper, and unrelatedly by Rachel Harrison), so a fuzzy search
  // has no way back to the right one on its own — only the folder's own id
  // does, and it has to actually be asked again once it can answer.
  const { db, invoke } = harness()
  const cacheRepo = require('../src/main/db/repo/cache')
  const cache = cacheRepo.forProvider(db, 'audnexus')
  const root = tempDir('honourbound')
  const folderRel = path.join('Books', 'Honourbound [1789992478]')
  fs.mkdirSync(path.join(root, folderRel), { recursive: true })
  fs.writeFileSync(path.join(root, folderRel, '01.m4b'), 'audio')

  // First scan: the id lookup misses and the title search that follows lands
  // on an unrelated book sharing the same title.
  cache.setById('1789992478', { metadata: null, notFound: true, reason: 'not_found' })
  cache.setBySearch('honourbound', 'books', {
    metadata: {
      asin: 'WRONGASIN1', title: 'Honourbound', authors: ['Wrong Author'],
      seriesName: null, seriesPosition: null, coverUrl: null,
    },
    matchScore: 0.75,
  })

  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root })
  const { scanId: firstScanId } = await invoke('library:scan', library.id)
  let first = null
  for (let i = 0; i < 300 && !first?.proposedRelativePath; i++) {
    await new Promise(r => setTimeout(r, 10))
    first = (await invoke('items:page', firstScanId, { filter: 'all' })).items[0]
  }
  assert.equal(first.metadata.asin, 'WRONGASIN1', 'reproduces the wrong first match')

  // The real id resolves now — nothing about the folder itself changed.
  cache.setById('1789992478', {
    metadata: {
      asin: '1789992478', title: 'Honourbound', authors: ['Right Author'],
      seriesName: null, seriesPosition: null, coverUrl: null,
    },
  })

  const { scanId: secondScanId } = await invoke('library:scan', library.id)
  let second = null
  for (let i = 0; i < 300 && !second?.proposedRelativePath; i++) {
    await new Promise(r => setTimeout(r, 10))
    second = (await invoke('items:page', secondScanId, { filter: 'all' })).items[0]
  }
  assert.equal(second.metadata.asin, '1789992478', 'the folder\'s own id wins over the stale match')
  assert.equal(second.metadata.authors[0], 'Right Author')
  db.close()
})

test('ipc: films loose in a flat library are reported rather than dropped', async () => {
  // Moving a file is Phase 7's. Until then a flat library has to look like
  // work to do rather than an empty one.
  const { db, invoke } = harness()
  const { library, scanId } = await movieLibrary(invoke, db, {
    tree: ['Casablanca (1942).mkv', 'Inception.2010.1080p/inception.mkv'],
  })

  const { skipped } = await invoke('scan:current', library.id)
  assert.ok(
    skipped.some(s => s.relativePath === 'Casablanca (1942).mkv' && /loose video file/.test(s.reason)),
    'the loose film is named, with a reason'
  )
  assert.equal((await invoke('items:page', scanId, { filter: 'all' })).total, 1, 'and it is not an item')
  db.close()
})

test('ipc: a movie library hands the renderer a movie vocabulary', async () => {
  const { db, invoke } = harness()
  const { library } = await invoke('libraries:add', {
    mediaType: 'movies', rootPath: tempDir('vocab'), options: { tmdbApiKey: 'k' },
  })

  const type = await invoke('media:type', library.id)
  assert.deepEqual(type.roles.map(r => r.id), ['movie'])
  assert.equal(type.idLabel, 'TMDB ID')
  assert.equal(type.card.byline, 'directors.0')
  assert.deepEqual(type.editFields.map(f => f.id), ['title', 'year', 'edition', 'imdbId', 'tmdbId'])
  assert.equal(type.searchWith, 'year')
  for (const key of type.diffOrder) {
    assert.equal(typeof type.diffLabels[key], 'string', `${key} has a label`)
  }
  assert.equal(type.diffLabels.location, 'the shelf it sits on', 'said the way a film library would')

  const tabs = await invoke('items:filters', library.id)
  assert.ok(tabs.some(f => f.id === 'missing_year'), 'a movie filter is offered')
  assert.ok(tabs.every(f => f.where === undefined), 'the SQL never leaves the main process')
  db.close()
})

test('ipc: a movie library with no key is not configured, and is not scanned', async () => {
  const { db, invoke } = harness()
  const { library } = await invoke('libraries:add', {
    mediaType: 'movies', rootPath: tempDir('nokey'),
  })

  const card = (await invoke('libraries:cards')).find(c => c.id === library.id)
  assert.equal(card.state.id, 'not_configured')
  assert.deepEqual(card.missingCredentials, ['tmdbApiKey'])
  db.close()
})

// --- television -----------------------------------------------------------

// A scanned show, resolved from the cache so nothing goes near the network.
async function tvLibrary(invoke, db, { tree, layout } = {}) {
  const cacheRepo = require('../src/main/db/repo/cache')
  const cache = cacheRepo.forProvider(db, 'tmdb-tv')

  cache.setBySearch('The Bear', null, {
    metadata: {
      showId: '136315', showName: 'The Bear', originalName: 'The Bear', showYear: '2022',
      coverUrl: null, seasons: [{ season: 0, episodeCount: 2 }, { season: 1, episodeCount: 8 }, { season: 2, episodeCount: 10 }],
    },
    matchScore: 1,
  })
  cache.setById('136315:s1', {
    metadata: { episodes: [
      { episode: 1, title: 'System', airDate: '2022-06-23' },
      { episode: 2, title: 'Hands', airDate: '2022-06-23' },
      { episode: 3, title: 'Brigade', airDate: '2022-06-23' },
    ] },
  })
  cache.setById('136315:s0', {
    metadata: { episodes: [{ episode: 1, title: 'A Christmas Bear', airDate: '2022-12-25' }] },
  })

  const root = tempDir('tv')
  for (const rel of tree) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, 'video')
  }

  const { library } = await invoke('libraries:add', {
    mediaType: 'tv', rootPath: root, name: 'TV Shows', options: { tmdbApiKey: 'seeded' },
  })
  if (layout) await invoke('libraries:update', library.id, { layout })

  const { scanId } = await invoke('library:scan', library.id)
  let items = []
  for (let i = 0; i < 400; i++) {
    items = (await invoke('items:page', scanId, { filter: 'all' })).items
    if (items.length >= tree.length && items.every(e => !e.pending)) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return { library, scanId, root, items, byName: n => items.find(e => e.folderName === n) }
}

test('ipc: a TV library can be added, scanned, approved and executed end to end', async () => {
  const { db, invoke } = harness()
  const { scanId, root, byName } = await tvLibrary(invoke, db, {
    tree: [
      path.join('The Bear', 'Season1', 'The.Bear.S01E01.1080p.WEB-DL.x264-NTb.mkv'),
      path.join('The Bear', 'Season1', 'The.Bear.S01E02.mkv'),
    ],
  })

  const first = byName('The.Bear.S01E01.1080p.WEB-DL.x264-NTb.mkv')
  assert.equal(first.kind, 'file', 'an episode is a file')
  assert.equal(first.metadata.title, 'System')
  assert.equal(
    first.proposedRelativePath,
    path.join('The Bear', 'Season 01', 'The Bear - S01E01 - System.mkv'),
    'the season folder is normalised and the file named for its episode'
  )

  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  const { results } = await invoke('proposals:execute', {
    scanId, approved: await invoke('items:approved', scanId),
  })
  assert.deepEqual(results.map(r => r.status).sort(), ['moved', 'moved'])
  assert.deepEqual(fs.readdirSync(path.join(root, 'The Bear', 'Season 01')).sort(), [
    'The Bear - S01E01 - System.mkv', 'The Bear - S01E02 - Hands.mkv',
  ])
  assert.ok(!fs.existsSync(path.join(root, 'The Bear', 'Season1')), 'the old season folder is gone')
  db.close()
})

test('ipc: an episode takes its subtitles with it', async () => {
  const { db, invoke } = harness()
  const { scanId, root } = await tvLibrary(invoke, db, {
    tree: [
      path.join('The Bear', 'Season 01', 'The.Bear.S01E01.mkv'),
      path.join('The Bear', 'Season 01', 'The.Bear.S01E01.en.srt'),
    ],
  })

  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  await invoke('proposals:execute', { scanId, approved: await invoke('items:approved', scanId) })

  assert.deepEqual(fs.readdirSync(path.join(root, 'The Bear', 'Season 01')).sort(), [
    'The Bear - S01E01 - System.en.srt', 'The Bear - S01E01 - System.mkv',
  ])
  db.close()
})

test('ipc: a special is approvable on its own but never in bulk', async () => {
  // Per the mock: specials and multi-episode files are kept out of bulk
  // actions.
  const { db, invoke } = harness()
  const { scanId, byName } = await tvLibrary(invoke, db, {
    tree: [
      path.join('The Bear', 'Season 01', 'The.Bear.S01E01.mkv'),
      path.join('The Bear', 'Specials', 'The.Bear.S00E01.mkv'),
    ],
  })

  const special = byName('The.Bear.S00E01.mkv')
  assert.ok(special.issues.some(i => i.code === 'special'))
  assert.ok(special.changed, 'it still has a proposal')

  const counts = await invoke('items:action-counts', scanId, { filter: 'all' })
  assert.equal(counts.fixable, 1, 'the special is not counted as bulk-fixable')

  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  const approved = await invoke('items:approved', scanId)
  assert.deepEqual(approved.map(e => e.folderName), ['The.Bear.S01E01.mkv'])

  // One at a time, it approves like anything else.
  assert.equal(await invoke('items:approve', scanId, special.path, true), true)
  assert.equal((await invoke('items:approved', scanId)).length, 2)
  db.close()
})

test('ipc: a file holding two episodes is kept out of bulk actions too', async () => {
  // It cannot be renamed to one episode's name without losing the other.
  const { db, invoke } = harness()
  const { scanId, byName } = await tvLibrary(invoke, db, {
    tree: [
      path.join('The Bear', 'Season 01', 'The.Bear.S01E01.mkv'),
      path.join('The Bear', 'Season 01', 'The.Bear.S01E02E03.mkv'),
    ],
  })

  const two = byName('The.Bear.S01E02E03.mkv')
  assert.ok(two.issues.some(i => i.code === 'multi_episode'))
  assert.equal(two.proposedRelativePath,
    path.join('The Bear', 'Season 01', 'The Bear - S01E02-E03 - Hands.mkv'),
    'and it is named for both')

  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  assert.deepEqual((await invoke('items:approved', scanId)).map(e => e.folderName), ['The.Bear.S01E01.mkv'])
  db.close()
})

test('ipc: an episode nothing can place is reported, never guessed', async () => {
  const { db, invoke } = harness()
  const { byName } = await tvLibrary(invoke, db, {
    tree: [path.join('The Bear', 'Season 01', 'Some Random File.mkv')],
  })

  const stray = byName('Some Random File.mkv')
  assert.ok(stray.issues.some(i => i.code === 'unnumbered'))
  assert.equal(stray.metadata, null, 'no metadata was invented for it')
  assert.equal(stray.proposedRelativePath, null, 'and no proposal')
  db.close()
})

test('ipc: a TV library uses its own layout presets', async () => {
  const { db, invoke } = harness()
  const { byName } = await tvLibrary(invoke, db, {
    tree: [path.join('The Bear', 'Season 01', 'The.Bear.S01E01.mkv')],
    layout: 'plex',
  })
  assert.equal(
    byName('The.Bear.S01E01.mkv').proposedRelativePath,
    path.join('The Bear (2022)', 'Season 01', 'The Bear (2022) - S01E01 - System.mkv')
  )
  db.close()
})

test('ipc: a TV library hands the renderer a television vocabulary', async () => {
  const { db, invoke } = harness()
  const { library } = await invoke('libraries:add', {
    mediaType: 'tv', rootPath: tempDir('tvvocab'), options: { tmdbApiKey: 'k' },
  })

  const type = await invoke('media:type', library.id)
  assert.deepEqual(type.roles.map(r => r.id), ['show', 'season', 'episode'])
  assert.equal(type.capabilities.moves, 'file')
  assert.equal(type.capabilities.renamesFiles, true)
  assert.equal(type.card.placeholder, '📺')
  for (const key of type.diffOrder) {
    assert.equal(typeof type.diffLabels[key], 'string', `${key} has a label`)
  }

  const tabs = await invoke('items:filters', library.id)
  assert.ok(tabs.some(f => f.id === 'special'), 'a television filter is offered')
  db.close()
})

// --- layout ---------------------------------------------------------------

// A scanned library with one series book and one standalone, resolved from the
// cache so nothing goes over the network. Both shapes matter: the standalone
// is what proves an empty {series?} drops its folder rather than leaving an
// empty one behind.
async function scannedLibrary(invoke, db, { layout } = {}) {
  const cacheRepo = require('../src/main/db/repo/cache')
  const cache = cacheRepo.forProvider(db, 'audnexus')
  const root = tempDir('layout')

  for (const [dir, metadata] of [
    ['Warbreaker [B003EZYDBO]', {
      asin: 'B003EZYDBO', title: 'Warbreaker', authors: ['Brandon Sanderson'],
      seriesName: null, seriesPosition: null, coverUrl: null,
    }],
    ['The Way of Kings [B003P2WO5E]', {
      asin: 'B003P2WO5E', title: 'The Way of Kings', authors: ['Brandon Sanderson'],
      seriesName: 'The Stormlight Archive', seriesPosition: '1', coverUrl: null,
    }],
  ]) {
    fs.mkdirSync(path.join(root, 'Books', dir), { recursive: true })
    fs.writeFileSync(path.join(root, 'Books', dir, '01.m4b'), 'audio')
    cache.setById(metadata.asin, { metadata })
  }

  const { library } = await invoke('libraries:add', {
    mediaType: 'audiobooks', rootPath: root, name: 'Audiobooks',
  })
  if (layout !== undefined) await invoke('libraries:update', library.id, { layout })

  const { scanId } = await invoke('library:scan', library.id)
  let items = []
  for (let i = 0; i < 300; i++) {
    items = (await invoke('items:page', scanId, { filter: 'all' })).items
    if (items.length === 2 && items.every(b => b.proposedRelativePath || b.issues?.some(i => i.code === 'layout_unfillable'))) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const by = title => items.find(b => b.metadata?.title === title)
  return { library, scanId, root, byTitle: by }
}

test('ipc: a layout an item cannot fill is reported on that item, not proposed a level up', async () => {
  const { db, invoke } = harness()
  // A standalone book has no series, and `{series}` here is not optional.
  const layout = '{author}/{series}/{title}'
  const { byTitle, library } = await scannedLibrary(invoke, db, { layout })

  const standalone = byTitle('Warbreaker')
  assert.equal(standalone.proposedRelativePath, null, 'not filed as its author folder\'s child by accident')
  assert.ok(standalone.issues.some(i => i.code === 'layout_unfillable'))
  assert.equal(standalone.metadata.asin, 'B003EZYDBO', 'what was found is kept')
  assert.equal(byTitle('The Way of Kings').proposedRelativePath,
    path.join('Brandon Sanderson', 'The Stormlight Archive', 'The Way of Kings'))

  const preview = await invoke('layout:preview', library.id, layout)
  assert.ok(preview.samples.some(s => s.to === null && /without a name/.test(s.error)))
  db.close()
})

// --- music ----------------------------------------------------------------

// A real MP3: an ID3v2.3 header, the frames, and one silent MPEG frame. A
// fully tagged track never reaches a provider, so a music library scans end to
// end without going near the network.
function id3(frames) {
  const body = Buffer.concat(Object.entries(frames).map(([id, value]) => {
    const data = Buffer.concat([Buffer.from([0x03]), Buffer.from(String(value), 'utf8'), Buffer.from([0])])
    const head = Buffer.alloc(10)
    head.write(id, 0, 'latin1')
    head.writeUInt32BE(data.length, 4)
    return Buffer.concat([head, data])
  }))
  const size = Buffer.from([(body.length >> 21) & 0x7f, (body.length >> 14) & 0x7f, (body.length >> 7) & 0x7f, body.length & 0x7f])
  const audio = Buffer.alloc(417)
  audio[0] = 0xff; audio[1] = 0xfb; audio[2] = 0x90
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0]), size, body, audio])
}

// Abbey Road as MusicBrainz returns it, plus a confirmed miss for everything
// else these fixtures use. A fully tagged track never asks a provider anything,
// but an untagged one does — and no test is allowed near the network.
const ABBEY_ROAD = {
  releaseId: '1b022e01-4da6-387b-8658-8678046e4cef',
  releaseGroupId: '8e739ee4-77b5-3e4e-9d33-1c8b0e0f4e8e',
  album: 'Abbey Road', albumArtist: 'The Beatles', year: '1969', edition: null,
  discTotal: 1, trackTotal: 3, coverUrl: null,
  discs: [{ disc: 1, tracks: [
    { track: 1, title: 'Come Together', artist: 'The Beatles' },
    { track: 2, title: 'Something', artist: 'The Beatles' },
    { track: 3, title: "Maxwell's Silver Hammer", artist: 'The Beatles' },
  ] }],
}

// `tree` maps a relative path to the tags that file carries, or null for one
// with none written into it at all.
async function musicLibrary(invoke, db, { tree, layout, misses = [] } = {}) {
  const cacheRepo = require('../src/main/db/repo/cache')
  const cache = cacheRepo.forProvider(db, 'musicbrainz')
  cache.setBySearch('Abbey Road', 'The Beatles', { metadata: ABBEY_ROAD, matchScore: 1 })
  cache.setById(ABBEY_ROAD.releaseId, { metadata: ABBEY_ROAD, matchScore: 1 })
  for (const [album, artist] of misses) {
    cache.setBySearch(album, artist, { metadata: null, notFound: true, matchScore: 0 })
  }

  const root = tempDir('music')
  for (const [rel, frames] of Object.entries(tree)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, frames ? id3(frames) : Buffer.from('not really audio'))
  }

  const { library } = await invoke('libraries:add', { mediaType: 'music', rootPath: root, name: 'Music' })
  if (layout) await invoke('libraries:update', library.id, { layout })

  const { scanId } = await invoke('library:scan', library.id)
  let items = []
  const total = Object.keys(tree).length
  for (let i = 0; i < 400; i++) {
    items = (await invoke('items:page', scanId, { filter: 'all' })).items
    if (items.length >= total && items.every(e => !e.pending)) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return { library, scanId, root, items, byName: n => items.find(e => e.folderName === n) }
}

const BEATLES = (track, title) => ({
  TIT2: title, TPE1: 'The Beatles', TPE2: 'The Beatles',
  TALB: 'Abbey Road', TRCK: `${track}/17`, TPOS: '1/1', TDRC: '1969',
})

test('ipc: a music library can be added, scanned, approved and executed end to end', async () => {
  const { db, invoke } = harness()
  const { scanId, root, byName } = await musicLibrary(invoke, db, {
    tree: {
      [path.join('beatles', 'abbey road', '01.mp3')]: BEATLES(1, 'Come Together'),
      [path.join('beatles', 'abbey road', 'Track 02.mp3')]: BEATLES(2, 'Something'),
    },
  })

  const first = byName('01.mp3')
  assert.equal(first.kind, 'file', 'a track is a file')
  assert.equal(first.metadata.source, 'tags', 'nothing was asked of a provider')
  assert.equal(first.metadata.title, 'Come Together')
  assert.equal(
    first.proposedRelativePath,
    path.join('The Beatles', '1969 - Abbey Road', '01 - Come Together.mp3'),
    'the artist and album folders are corrected by the track\'s own move'
  )

  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  const { results } = await invoke('proposals:execute', {
    scanId, approved: await invoke('items:approved', scanId),
  })

  assert.deepEqual(results.map(r => r.status).sort(), ['moved', 'moved'])
  assert.deepEqual(fs.readdirSync(path.join(root, 'The Beatles', '1969 - Abbey Road')).sort(), [
    '01 - Come Together.mp3', '02 - Something.mp3',
  ])
  assert.ok(!fs.existsSync(path.join(root, 'beatles')), 'the old artist folder is pruned once it empties')
  db.close()
})

test('ipc: the tags win over the path, which is the thing the path got wrong', async () => {
  // Every other media type reads the folder name because it is all there is.
  // Here the folder says one thing and the file says another, and the file was
  // written once by whatever ripped the disc.
  const { db, invoke } = harness()
  const { byName } = await musicLibrary(invoke, db, {
    tree: {
      [path.join('Various', 'Unknown Album', '05 - track.mp3')]: BEATLES(5, 'Octopus’s Garden'),
    },
  })

  const track = byName('05 - track.mp3')
  assert.equal(track.metadata.albumArtist, 'The Beatles')
  assert.equal(track.metadata.album, 'Abbey Road')
  assert.equal(track.proposedRelativePath,
    path.join('The Beatles', '1969 - Abbey Road', '05 - Octopus’s Garden.mp3'))
  db.close()
})

test('ipc: a track carries its lyrics file with it', async () => {
  const { db, invoke } = harness()
  const { scanId, root } = await musicLibrary(invoke, db, {
    tree: { [path.join('beatles', 'abbey road', '01.mp3')]: BEATLES(1, 'Come Together') },
  })
  fs.writeFileSync(path.join(root, 'beatles', 'abbey road', '01.lrc'), 'lyrics')

  // Rescan so the sidecar is seen, then move.
  const rescan = await invoke('library:scan', (await invoke('libraries:list'))[0].id)
  for (let i = 0; i < 400; i++) {
    const { items } = await invoke('items:page', rescan.scanId, { filter: 'all' })
    if (items.length > 0 && items.every(e => !e.pending)) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await invoke('items:approve-matching', rescan.scanId, { filter: 'all', mode: 'fixable' })
  await invoke('proposals:execute', {
    scanId: rescan.scanId, approved: await invoke('items:approved', rescan.scanId),
  })

  assert.deepEqual(fs.readdirSync(path.join(root, 'The Beatles', '1969 - Abbey Road')).sort(), [
    '01 - Come Together.lrc', '01 - Come Together.mp3',
  ])
  assert.ok(scanId, 'the first scan is what put the library there')
  db.close()
})

test('ipc: a track with nothing written in it is filed from its path, and never in bulk', async () => {
  // An untagged rip is placed by guesswork, so it is approvable one at a time
  // and left out of the bulk counts.
  const { db, invoke } = harness()
  const { scanId, byName } = await musicLibrary(invoke, db, {
    tree: { [path.join('Nirvana', '1991 - Nevermind', '01 - Smells Like Teen Spirit.mp3')]: null },
    misses: [['Nevermind', 'Nirvana']],
  })

  const track = byName('01 - Smells Like Teen Spirit.mp3')
  assert.equal(track.classification, 'untagged')

  const counts = await invoke('items:action-counts', scanId, { filter: 'all' })
  assert.equal(counts.fixable, 0, 'a guess is never swept up')

  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  assert.deepEqual(await invoke('items:approved', scanId), [], 'and nothing was selected')
  db.close()
})

test('ipc: a track nothing can number is reported, never guessed', async () => {
  const { db, invoke } = harness()
  const { byName } = await musicLibrary(invoke, db, {
    tree: { [path.join('The Beatles', 'Abbey Road', 'unknown.mp3')]: null },
  })

  const track = byName('unknown.mp3')
  assert.equal(track.classification, 'unnumbered')
  assert.equal(track.proposedRelativePath, null, 'filing it as some other track is worse')
  assert.ok(track.issues.some(i => i.code === 'unnumbered'))
  db.close()
})

test('ipc: an untagged track the record can name gets its number from the record', async () => {
  // The one place a title is allowed to do the placing: nothing numbered this
  // file, but the record has exactly one track by that name.
  const { db, invoke } = harness()
  const { byName } = await musicLibrary(invoke, db, {
    tree: { [path.join('The Beatles', 'Abbey Road', 'Something.mp3')]: null },
  })

  const track = byName('Something.mp3')
  assert.equal(track.metadata.track, 2)
  assert.equal(track.proposedRelativePath,
    path.join('The Beatles', '1969 - Abbey Road', '02 - Something.mp3'))
  assert.ok(!track.issues.some(i => i.code === 'unnumbered'),
    'the record answered the question the file could not')
  db.close()
})

test('ipc: a music library uses its own layout presets', async () => {
  const { db, invoke } = harness()
  const { byName } = await musicLibrary(invoke, db, {
    tree: { [path.join('beatles', 'abbey road', '01.mp3')]: BEATLES(1, 'Come Together') },
    layout: 'plex',
  })

  assert.equal(byName('01.mp3').proposedRelativePath,
    path.join('The Beatles', 'Abbey Road (1969)', '01 - Come Together.mp3'))
  db.close()
})

test('ipc: a music library hands the renderer a music vocabulary', async () => {
  const { db, invoke } = harness()
  const { library } = await musicLibrary(invoke, db, {
    tree: { [path.join('beatles', 'abbey road', '01.mp3')]: BEATLES(1, 'Come Together') },
  })

  const type = await invoke('media:type', library.id)
  assert.deepEqual(type.roles.map(r => r.id), ['albumArtist', 'album', 'track'])
  assert.equal(type.capabilities.moves, 'file')
  assert.equal(type.capabilities.renamesFiles, true)
  assert.equal(type.card.placeholder, '🎵')
  assert.equal(type.diffLabels.albumArtist, 'artist folder')
  assert.equal(type.diffLabels.trackTitle, 'track title')
  assert.equal(type.diffLabels.location, 'the artist or album folder')
  for (const key of type.diffOrder) {
    assert.equal(typeof type.diffLabels[key], 'string', `${key} has a label`)
  }

  const tabs = await invoke('items:filters', library.id)
  assert.ok(tabs.some(f => f.id === 'various_artists'), 'a music filter is offered')
  db.close()
})

test('ipc: a track can be corrected by hand and re-proposed from its row', async () => {
  // The row keeps only the part of the record a rebuild reads — the summary is
  // otherwise the same object written once per track. This is the path that
  // proves the trimmed version is still enough.
  const { db, invoke } = harness()
  const { scanId, root, byName } = await musicLibrary(invoke, db, {
    tree: { [path.join('beatles', 'abbey road', '01.mp3')]: BEATLES(1, 'Come Together') },
  })

  const track = byName('01.mp3')
  const preview = await invoke('proposals:preview', {
    scanId,
    itemPath: path.join(root, 'beatles', 'abbey road', '01.mp3'),
    overrides: { albumArtist: 'The Beatles', album: 'Abbey Road', year: '1969', track: '1', title: 'Come Together', disc: '2' },
  })

  assert.equal(preview.proposedPath,
    path.join(root, 'The Beatles', '1969 - Abbey Road', '2-01 - Come Together.mp3'),
    'naming a disc by hand says the record has more than one')
  assert.ok(track.metadata, 'and the scan had already proposed one without any of that')
  db.close()
})

test('ipc: a music library and an audiobook one cannot read each other\'s cache', async () => {
  // The collision this was always going to hit: `abbey road|the beatles` is a
  // search key in both namespaces, and a flat cache would have handed one
  // whatever the other had stored.
  const { db, invoke } = harness()
  const cacheRepo = require('../src/main/db/repo/cache')
  cacheRepo.forProvider(db, 'audnexus').setBySearch('Abbey Road', 'The Beatles', {
    metadata: { asin: 'B000000000', title: 'Abbey Road', authors: ['The Beatles'] },
  })

  const mb = cacheRepo.forProvider(db, 'musicbrainz')
  assert.equal(mb.getBySearch('Abbey Road', 'The Beatles'), null, 'a different provider, a different key space')

  await musicLibrary(invoke, db, {
    tree: { [path.join('beatles', 'abbey road', '01.mp3')]: BEATLES(1, 'Come Together') },
  })
  const library = (await invoke('libraries:list')).find(l => l.mediaType === 'music')
  const stats = await invoke('cache:stats', library.id)
  assert.ok(stats, 'a music library reports its own provider\'s cache')
  db.close()
})

test('ipc: the library\'s layout is what a scan proposes', async () => {
  const { db, invoke } = harness()
  const { byTitle } = await scannedLibrary(invoke, db)

  assert.equal(byTitle('The Way of Kings').proposedRelativePath,
    path.join('Brandon Sanderson', 'The Stormlight Archive', '01 - The Way of Kings [B003P2WO5E]'))
  assert.equal(byTitle('Warbreaker').proposedRelativePath,
    path.join('Brandon Sanderson', 'Warbreaker [B003EZYDBO]'),
    'no series means no empty series folder')
  db.close()
})

test('ipc: choosing a different layout changes what the next scan proposes', async () => {
  // Phase 5's "done when", end to end.
  const { db, invoke } = harness()
  const { byTitle } = await scannedLibrary(invoke, db, { layout: 'flat' })

  assert.equal(byTitle('The Way of Kings').proposedRelativePath,
    path.join('Brandon Sanderson', 'The Way of Kings [B003P2WO5E]'),
    'the flat preset files a series book directly under its author')
  db.close()
})

test('ipc: a layout written by hand is honoured as written', async () => {
  const { db, invoke } = harness()
  const { byTitle } = await scannedLibrary(invoke, db, {
    layout: '{author}/{series?}/{title}{ [asin]}',
  })

  assert.equal(byTitle('The Way of Kings').proposedRelativePath,
    path.join('Brandon Sanderson', 'The Stormlight Archive', 'The Way of Kings [B003P2WO5E]'),
    'dropping {position} drops the number prefix')
  db.close()
})

test('ipc: a layout that cannot render never reaches the database', async () => {
  const { db, invoke } = harness()
  const { library } = await invoke('libraries:add', {
    mediaType: 'audiobooks', rootPath: tempDir('badlayout'),
  })

  await assert.rejects(() => invoke('libraries:update', library.id, { layout: '{narrator}/{title}' }),
    /No such token/)
  await assert.rejects(() => invoke('libraries:update', library.id, { layout: '{author}/Books' }),
    /last folder/)
  assert.equal(session.libraryOr(db, library.id).layout, null, 'the library kept the default')
  db.close()
})

test('ipc: a layout is previewed against real items from the library', async () => {
  const { db, invoke } = harness()
  const { library } = await scannedLibrary(invoke, db)

  const preview = await invoke('layout:preview', library.id, 'flat')
  assert.equal(preview.error, null)
  assert.equal(preview.samples.length, 2)
  assert.ok(
    preview.samples.some(s => s.to === path.join('Brandon Sanderson', 'The Way of Kings [B003P2WO5E]')),
    'the preview lays the item out the way the layout being previewed would'
  )
  // Deliberately not saved: the preview is what the user is considering, not
  // what the library is on.
  assert.equal(session.libraryOr(db, library.id).layout, null)
  db.close()
})

test('ipc: previewing a broken pattern explains it rather than throwing', async () => {
  const { db, invoke } = harness()
  const { library } = await scannedLibrary(invoke, db)

  const preview = await invoke('layout:preview', library.id, '{author}/{title')
  assert.match(preview.error, /never closed/)
  assert.deepEqual(preview.samples, [])
  db.close()
})

test('ipc: a library with nothing scanned yet previews without samples', async () => {
  const { db, invoke } = harness()
  const { library } = await invoke('libraries:add', {
    mediaType: 'audiobooks', rootPath: tempDir('unscanned'),
  })

  const preview = await invoke('layout:preview', library.id, null)
  assert.equal(preview.error, null)
  assert.deepEqual(preview.samples, [])
  db.close()
})

test('ipc: a library hands the renderer its type, not just its name', async () => {
  // The review screen reads the roles and the words for a diff from here —
  // it is what stops the cards knowing what an audiobook is.
  const { db, invoke } = harness()
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: tempDir('type') })

  const type = await invoke('media:type', library.id)
  assert.deepEqual(type.roles.map(r => r.id), ['author', 'series', 'book'])
  assert.equal(type.idLabel, 'Audible ID')
  assert.equal(type.capabilities.renamesFiles, false)

  // Every difference the diff can report has a word for it, in a fixed order.
  for (const key of type.diffOrder) {
    assert.equal(typeof type.diffLabels[key], 'string', `${key} has a label`)
  }
  // `location` is the core's own: a move no role of the type's accounts for.
  assert.deepEqual(type.diffOrder, ['author', 'series', 'location', 'name', 'number', 'asin', 'padding', 'title'])
  db.close()
})

test('ipc: the review tabs are the type\'s, and asking needs a library', async () => {
  const { db, invoke } = harness()
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: tempDir('tabs') })

  const tabs = await invoke('items:filters', library.id)
  assert.ok(tabs.some(f => f.id === 'missing_asin'), 'an audiobook filter is offered')
  assert.ok(tabs.every(f => f.label && f.help), 'each tab can label itself')
  assert.ok(tabs.every(f => f.where === undefined), 'the SQL never leaves the main process')
  db.close()
})

// --- scanning one folder of a library --------------------------------------

function book(asin, title, author) {
  return { asin, title, authors: [author], seriesName: null, seriesPosition: null, coverUrl: null }
}

async function settled(invoke, scanId) {
  let items = []
  for (let i = 0; i < 400; i++) {
    items = (await invoke('items:page', scanId, { filter: 'all' })).items
    if (items.length > 0 && items.every(b => !b.pending)) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return items
}

async function audiobookLibrary(invoke, db, books) {
  const cache = require('../src/main/db/repo/cache').forProvider(db, 'audnexus')
  const root = tempDir('partial')
  const add = (rel, meta) => {
    fs.mkdirSync(path.join(root, rel), { recursive: true })
    fs.writeFileSync(path.join(root, rel, '01.m4b'), 'audio')
    cache.setById(meta.asin, { metadata: meta })
  }
  for (const [rel, meta] of books) add(rel, meta)
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root, name: 'Books' })
  const { scanId } = await invoke('library:scan', library.id)
  const items = await settled(invoke, scanId)
  return { library, root, scanId, items, add }
}

test('ipc: dropping a folder scans its top-level folder and keeps the rest of the library', async () => {
  const { db, invoke } = harness()
  const { library, root, scanId, items, add } = await audiobookLibrary(invoke, db, [
    [path.join('Brandon Sanderson', 'Warbreaker [B003EZYDBO]'), book('B003EZYDBO', 'Warbreaker', 'Brandon Sanderson')],
    [path.join('Rachel Aaron', 'Nice Dragons [B00OINDP7O]'), book('B00OINDP7O', 'Nice Dragons Finish Last', 'Rachel Aaron')],
  ])
  assert.equal(items.length, 2)
  const aaron = items.find(b => b.relativePath.startsWith('Rachel Aaron'))
  await invoke('items:approve', scanId, aaron.path, true)

  // A new book lands under Sanderson, and a folder *inside* it is what gets
  // dropped: the scan widens to the author, never narrower.
  add(path.join('Brandon Sanderson', 'Elantris [B002UZJGYY]'), book('B002UZJGYY', 'Elantris', 'Brandon Sanderson'))
  fs.mkdirSync(path.join(root, 'Brandon Sanderson', 'Elantris [B002UZJGYY]', 'extras'))

  const partial = await invoke('library:scan-folder', library.id,
    path.join(root, 'Brandon Sanderson', 'Elantris [B002UZJGYY]', 'extras'))
  assert.deepEqual(partial.partial, { folder: 'Brandon Sanderson', found: 2, added: 1 })
  assert.equal(partial.total, 3, 'the rest of the library is still in the scan')
  assert.notEqual(partial.scanId, scanId)

  const after = await settled(invoke, partial.scanId)
  assert.deepEqual(after.map(b => b.metadata?.title).sort(), ['Elantris', 'Nice Dragons Finish Last', 'Warbreaker'])
  const kept = after.find(b => b.relativePath.startsWith('Rachel Aaron'))
  assert.equal(kept.approved, true, 'a selection outside the folder survives')
  assert.deepEqual(kept.issues, aaron.issues)
  assert.equal(kept.proposedRelativePath, aaron.proposedRelativePath)
  db.close()
})

test('ipc: a partial scan finds a duplicate of something outside the folder it walked', async () => {
  // Being a duplicate is a fact about two folders. The one outside the drop
  // is flagged too, which only happens if it is classified alongside.
  const { db, invoke } = harness()
  const warbreaker = book('B003EZYDBO', 'Warbreaker', 'Brandon Sanderson')
  const { library, root, add } = await audiobookLibrary(invoke, db, [
    [path.join('Books', 'Warbreaker [B003EZYDBO]'), warbreaker],
  ])
  add(path.join('Brandon Sanderson', 'Warbreaker [B003EZYDBO]'), warbreaker)

  const { scanId } = await invoke('library:scan-folder', library.id, path.join(root, 'Brandon Sanderson'))
  const after = await settled(invoke, scanId)
  assert.equal(after.length, 2)
  for (const item of after) {
    assert.equal(item.classification, 'duplicate', item.relativePath)
    assert.ok(item.issues.some(i => i.code === 'duplicate'), item.relativePath)
  }
  db.close()
})

test('ipc: a partial scan notices what was removed from the folder', async () => {
  const { db, invoke } = harness()
  const { library, root } = await audiobookLibrary(invoke, db, [
    [path.join('Brandon Sanderson', 'Warbreaker [B003EZYDBO]'), book('B003EZYDBO', 'Warbreaker', 'Brandon Sanderson')],
    [path.join('Rachel Aaron', 'Nice Dragons [B00OINDP7O]'), book('B00OINDP7O', 'Nice Dragons Finish Last', 'Rachel Aaron')],
  ])
  fs.rmSync(path.join(root, 'Brandon Sanderson', 'Warbreaker [B003EZYDBO]'), { recursive: true })

  const result = await invoke('library:scan-folder', library.id, path.join(root, 'Brandon Sanderson'))
  assert.equal(result.total, 1)
  assert.deepEqual(result.partial, { folder: 'Brandon Sanderson', found: 0, added: 0 })
  db.close()
})

test('ipc: a dropped folder the library cannot scan is refused, and says why', async () => {
  const { db, invoke } = harness()
  const root = tempDir('refuse')
  fs.mkdirSync(path.join(root, 'Author', 'Book'), { recursive: true })
  fs.writeFileSync(path.join(root, 'loose.m4b'), 'audio')
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root })

  await assert.rejects(() => invoke('library:scan-folder', library.id, path.join(root, 'Author')),
    /whole library once/, 'there is no rest of the library to keep yet')

  await invoke('library:scan', library.id)
  await assert.rejects(() => invoke('library:scan-folder', library.id, tempDir('elsewhere')), /not inside this library/)
  await assert.rejects(() => invoke('library:scan-folder', library.id, root), /whole library/)
  await assert.rejects(() => invoke('library:scan-folder', library.id, path.join(root, 'loose.m4b')), /is a file/)
  await assert.rejects(() => invoke('library:scan-folder', library.id, path.join(root, '..', path.basename(root), '..')),
    /not inside this library/, 'a path that climbs out is resolved before it is trusted')
  db.close()
})

test('ipc: a partial music scan reads the dropped artist\'s tags and nobody else\'s', async () => {
  const { db, invoke } = harness()
  const floyd = path.join('Pink Floyd', '1977 - Animals', '01 - Pigs on the Wing.mp3')
  const { library, root, byName } = await musicLibrary(invoke, db, {
    tree: {
      [path.join('The Beatles', '1969 - Abbey Road', '01 - Come Together.mp3')]: BEATLES(1, 'Come Together'),
      [floyd]: {
        TIT2: 'Pigs on the Wing', TPE1: 'Pink Floyd', TPE2: 'Pink Floyd',
        TALB: 'Animals', TRCK: '1/5', TPOS: '1/1', TDRC: '1977',
      },
    },
    misses: [['Animals', 'Pink Floyd']],
  })
  const before = byName('01 - Pigs on the Wing.mp3')
  assert.equal(before.metadata.source, 'tags')

  // Were the partial scan to read this file again it would find nothing in
  // it, and the track would come back untagged.
  fs.writeFileSync(path.join(root, floyd), 'not really audio')
  const added = path.join(root, 'The Beatles', '1969 - Abbey Road', '02 - Something.mp3')
  fs.writeFileSync(added, id3(BEATLES(2, 'Something')))

  const result = await invoke('library:scan-folder', library.id, added)
  assert.deepEqual(result.partial, { folder: 'The Beatles', found: 2, added: 1 })
  const after = await settled(invoke, result.scanId)
  assert.equal(after.length, 3)
  const kept = after.find(t => t.folderName === '01 - Pigs on the Wing.mp3')
  assert.equal(kept.classification, before.classification)
  assert.equal(kept.metadata.source, 'tags', 'outside the drop, nothing was re-read')
  assert.equal(after.find(t => t.folderName === '02 - Something.mp3').metadata.title, 'Something')
  db.close()
})

// --- the window is not for the life of the process ------------------------

// On macOS closing the window leaves the app running and the Dock makes a new
// one. The handlers are registered once, so they have to ask for the window
// each time rather than keep the first — a destroyed one throws on send.
test('ipc: a window closed and reopened still gets progress, and the work does not fail', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-ipc-'))
  const db = open(path.join(dir, 'snail-wrangler.db'))
  const first = fakeWindow()
  let current = first
  handlers.clear()
  registerHandlers(() => current, db)
  const invoke = async (channel, ...args) => handlers.get(channel)({}, ...args)

  const root = tempDir('reopen')
  const book = path.join(root, 'Brandon Sanderson', 'Warbreaker [B003EZYDBO]')
  fs.mkdirSync(book, { recursive: true })
  fs.writeFileSync(path.join(book, '01.m4b'), '')
  // Seeded, so the lookup behind the scan never reaches the network.
  require('../src/main/db/repo/cache').forProvider(db, 'audnexus').setById('B003EZYDBO', {
    metadata: {
      asin: 'B003EZYDBO', title: 'Warbreaker', authors: ['Brandon Sanderson'],
      seriesName: null, seriesPosition: null, coverUrl: null,
    },
  })
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root, name: 'Audiobooks' })

  // Closed: a destroyed window throws if anything still talks to it.
  first.isDestroyed = () => true
  first.webContents.send = () => { throw new Error('Object has been destroyed') }
  current = null
  const unwatched = await invoke('library:scan', library.id)
  assert.equal(unwatched.total, 1, 'nobody watching is no reason for a scan to fail')

  // Reopened from the Dock.
  const second = fakeWindow()
  current = second
  await invoke('library:scan', library.id)
  assert.ok(second.sent.some(([channel]) => channel === 'scan:progress'), 'progress reaches the new window')

  // Its lookups report to the new window too, and finish before the
  // database is closed under them.
  for (let i = 0; i < 200 && !second.sent.some(([channel]) => channel === 'metadata:done'); i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(second.sent.some(([channel]) => channel === 'metadata:done'))
  db.close()
})

// --- cancelling -----------------------------------------------------------

function seededBookLibrary(db, name) {
  const root = tempDir(name)
  const book = path.join(root, 'Brandon Sanderson', 'Warbreaker [B003EZYDBO]')
  fs.mkdirSync(book, { recursive: true })
  fs.writeFileSync(path.join(book, '01.m4b'), '')
  require('../src/main/db/repo/cache').forProvider(db, 'audnexus').setById('B003EZYDBO', {
    metadata: {
      asin: 'B003EZYDBO', title: 'Warbreaker', authors: ['Brandon Sanderson'],
      seriesName: null, seriesPosition: null, coverUrl: null,
    },
  })
  return root
}

const until = async (check, tries = 200) => {
  for (let i = 0; i < tries && !(await check()); i++) await new Promise(r => setTimeout(r, 10))
  return check()
}

// A scan cancelled while it walks or reads tags holds part of the library.
// Stored, it would tell every count the rest had gone and read every item it
// did reach as "no match".
test('ipc: a scan cancelled before it is stored leaves the library on the scan it had', async () => {
  const { db, invoke } = harness()
  const root = seededBookLibrary(db, 'cancel-mid')
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root, name: 'Books' })

  const first = await invoke('library:scan', library.id)
  await until(async () => (await invoke('scan:current', library.id))?.scan?.status === 'done')

  const audiobooks = require('../src/main/media').get('audiobooks')
  const classifyAll = audiobooks.classifyAll
  audiobooks.classifyAll = async (...args) => {
    await invoke('library:cancel', library.id)
    return classifyAll(...args)
  }
  let cancelled
  try {
    cancelled = await invoke('library:scan', library.id)
  } finally {
    audiobooks.classifyAll = classifyAll
  }

  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.scanId, first.scanId, 'no new scan was stored')
  const card = (await invoke('libraries:cards')).find(c => c.id === library.id)
  assert.notEqual(card.state.id, 'scanning', 'nothing is left running')
  db.close()
})

test('ipc: a first scan cancelled before it is stored has nothing to open', async () => {
  const { db, invoke } = harness()
  const root = seededBookLibrary(db, 'cancel-first')
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root, name: 'Books' })

  const audiobooks = require('../src/main/media').get('audiobooks')
  const classifyAll = audiobooks.classifyAll
  audiobooks.classifyAll = async (...args) => {
    await invoke('library:cancel', library.id)
    return classifyAll(...args)
  }
  try {
    assert.equal(await invoke('library:scan', library.id), null)
  } finally {
    audiobooks.classifyAll = classifyAll
  }
  assert.equal(await invoke('scan:current', library.id), null)
  db.close()
})

// The cancel flag used to live in the provider, shared by every library of
// that type: stopping one turned the rest of another into silent misses.
test('ipc: cancelling one library leaves another library of the same type alone', async () => {
  const { db, invoke, win } = harness()
  const a = (await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: seededBookLibrary(db, 'cancel-a'), name: 'A' })).library
  const rootB = seededBookLibrary(db, 'cancel-b')
  // A second book, so B has a lookup still to make after A is cancelled —
  // the first is under way before the scan even returns.
  const second = path.join(rootB, 'Brandon Sanderson', 'Elantris [B002UZN3YW]')
  fs.mkdirSync(second, { recursive: true })
  fs.writeFileSync(path.join(second, '01.m4b'), '')
  require('../src/main/db/repo/cache').forProvider(db, 'audnexus').setById('B002UZN3YW', {
    metadata: {
      asin: 'B002UZN3YW', title: 'Elantris', authors: ['Brandon Sanderson'],
      seriesName: null, seriesPosition: null, coverUrl: null,
    },
  })
  const b = (await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: rootB, name: 'B' })).library

  // B's lookups are held until A has been cancelled, so they are made after
  // it rather than racing it.
  const audiobooks = require('../src/main/media').get('audiobooks')
  const identify = audiobooks.identify
  let release
  const gate = new Promise(resolve => { release = resolve })
  audiobooks.identify = async (...args) => { await gate; return identify(...args) }
  let scanId
  try {
    ({ scanId } = await invoke('library:scan', b.id))
    await invoke('library:cancel', a.id)
    release()

    assert.ok(await until(() => win.sent.some(([c, d]) => c === 'metadata:done' && d.libraryId === b.id)))
  } finally {
    audiobooks.identify = identify
  }
  const titles = (await invoke('items:page', scanId, { filter: 'all' })).items.map(i => i.metadata?.title).sort()
  assert.deepEqual(titles, ['Elantris', 'Warbreaker'], 'B still identified both its books')
  db.close()
})

// --- carried approvals ----------------------------------------------------

// What was approved is a proposal, not a path. A rescan that proposes
// somewhere else for the same folder must not move it there on an approval
// given for somewhere different.
test('ipc: a carried approval survives a rescan only while its proposal is unchanged', async () => {
  const { db, invoke } = harness()
  const { library, scanId } = await movieLibrary(invoke, db, {
    tree: [
      'Inception.2010.1080p.BluRay.x264-SPARKS/inception.mkv',
      path.join('Action', 'The Matrix (1999)', 'matrix.mkv'),
    ],
  })
  await invoke('items:approve-matching', scanId, { filter: 'all', mode: 'fixable' })
  assert.equal((await invoke('items:approved', scanId)).length, 2)

  const rescan = async () => {
    const { scanId: next } = await invoke('library:scan', library.id)
    await until(async () => (await invoke('items:page', next, { filter: 'all' })).items.every(m => !m.pending))
    return next
  }

  const same = await rescan()
  assert.equal((await invoke('items:approved', same)).length, 2, 'the same proposals keep their approval')

  // Same folders, a layout that now puts the IMDb id in the name.
  await invoke('libraries:update', library.id, { layout: 'plex-imdb' })
  const moved = await rescan()
  const items = (await invoke('items:page', moved, { filter: 'all' })).items
  assert.ok(items.every(m => m.proposedRelativePath.includes('{imdb-')), 'the proposals did change')
  assert.equal((await invoke('items:approved', moved)).length, 0, 'and nothing is approved for them')
  db.close()
})

// --- stale cache entries ----------------------------------------------------

test('ipc: a film served stale from the cache is refreshed behind the scan, as a book is', async () => {
  const { db, invoke } = harness()
  const movies = require('../src/main/media').get('movies')
  const { identify, refreshById } = movies
  const refreshed = []
  movies.identify = async (...args) => ({ ...(await identify(...args)), stale: true })
  movies.refreshById = async id => { refreshed.push(id); return true }
  try {
    await movieLibrary(invoke, db, { tree: ['Inception.2010.1080p.BluRay.x264-SPARKS/inception.mkv'] })
    assert.ok(await until(() => refreshed.length > 0))
    assert.deepEqual(refreshed, ['27205'], 'refreshed by its TMDB id')
  } finally {
    movies.identify = identify
    movies.refreshById = refreshById
  }
  db.close()
})

test('ipc: a stale TV show is refreshed once for all its episodes, as the type names it', async () => {
  const { db, invoke } = harness()
  const tv = require('../src/main/media').get('tv')
  const { identify, refreshById } = tv
  const refreshed = []
  tv.identify = async (...args) => {
    const res = await identify(...args)
    return { ...res, stale: true, refresh: [{ kind: 'show', name: 'The Bear', showId: '136315' }] }
  }
  tv.refreshById = async target => { refreshed.push(target); return true }
  try {
    await tvLibrary(invoke, db, { tree: [
      'The Bear/Season 01/The Bear - S01E01.mkv',
      'The Bear/Season 01/The Bear - S01E02.mkv',
      'The Bear/Season 01/The Bear - S01E03.mkv',
    ] })
    assert.ok(await until(() => refreshed.length > 0))
    await new Promise(r => setTimeout(r, 50))
    assert.deepEqual(refreshed, [{ kind: 'show', name: 'The Bear', showId: '136315' }], 'once, and by the show, not an episode id')
  } finally {
    tv.identify = identify
    tv.refreshById = refreshById
  }
  db.close()
})

// --- moving a library's root --------------------------------------------------

test('ipc: moving a root onto another library of the same type says so, in words', async () => {
  const { db, invoke } = harness()
  const one = tempDir('root-one')
  const two = tempDir('root-two')
  const { library: a } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: one, name: 'Upstairs' })
  await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: two, name: 'Downstairs' })

  await assert.rejects(invoke('libraries:update', a.id, { rootPath: two }), /already the "Downstairs" library/)
  await assert.rejects(invoke('libraries:update', a.id, { rootPath: path.join(one, 'nope') }), /doesn't exist/)
  const kept = await invoke('libraries:update', a.id, { rootPath: one, name: 'Renamed' })
  assert.equal(kept.name, 'Renamed', 'an unchanged root is not re-checked')
  db.close()
})

test('ipc: a library update changes only what the settings screen can', async () => {
  const { db, invoke } = harness()
  const root = tempDir('patch')
  const { library } = await invoke('libraries:add', { mediaType: 'movies', rootPath: root, options: { tmdbApiKey: 'k' } })

  await assert.rejects(invoke('libraries:update', library.id, { mediaType: 'audiobooks' }), /media type can't be changed/)
  const kept = await invoke('libraries:update', library.id, {
    mediaType: 'movies', archivedAt: '2026-01-01', name: 'Films',
    options: { foldFlatFiles: true, smuggled: 'x' },
  })
  assert.equal(kept.name, 'Films')
  assert.equal(kept.mediaType, 'movies')
  const stored = require('../src/main/db/repo/libraries').get(db, library.id)
  assert.equal(stored.archivedAt ?? null, null, 'not a settings field')
  assert.equal(stored.options.foldFlatFiles, true)
  assert.equal(stored.options.smuggled, undefined, 'an undeclared option has nowhere to have come from')
  await assert.rejects(invoke('libraries:update', 9999, { name: 'x' }), /no longer exists/)
  db.close()
})

test('ipc: the bridge has no way to create a library without the add flow\'s checks', async () => {
  const { db } = harness()
  assert.equal(handlers.has('libraries:ensure'), false)
  db.close()
})

test('ipc: history says what moved where, in the library\'s own terms', async () => {
  const { db, invoke } = harness()
  const root = tempDir('hist')
  const executor = require('../src/main/executor')
  const from = path.join(root, 'Books', 'Warbreaker')
  const to = path.join(root, 'Brandon Sanderson', 'Warbreaker')
  fs.mkdirSync(from, { recursive: true })
  const { library } = await invoke('libraries:add', { mediaType: 'audiobooks', rootPath: root })
  const batchId = executor.planBatch(root, [{ path: from, proposedPath: to }])
  await executor.moveFolder({ path: from, proposedPath: to }, root, batchId)

  const [batch] = await invoke('history:list', library.id)
  assert.equal(batch.entries[0].relFrom, path.join('Books', 'Warbreaker'))
  assert.equal(batch.entries[0].relTo, path.join('Brandon Sanderson', 'Warbreaker'))

  // Something now sits where the book came from, so it cannot go back.
  fs.mkdirSync(from, { recursive: true })
  const [failed] = await invoke('history:undo', library.id, batchId)
  assert.notEqual(failed.status, 'undone')
  assert.equal(failed.relFrom, path.join('Brandon Sanderson', 'Warbreaker'), 'named where it still is')
  assert.match(failed.reason, /occupied/)
  db.close()
})

// --- the plan export ------------------------------------------------------------

test('ipc: a plan export has the type\'s own columns, not an audiobook\'s', async () => {
  const { db, invoke } = harness()
  const { scanId } = await movieLibrary(invoke, db, { tree: ['Inception.2010.1080p.BluRay.x264-SPARKS/inception.mkv'] })
  const out = path.join(tempDir('export'), 'plan.csv')
  const save = electronStub.dialog.showSaveDialog
  electronStub.dialog.showSaveDialog = async () => ({ canceled: false, filePath: out })
  try {
    const result = await invoke('plan:export', { scanId, filter: 'all' })
    assert.equal(result.saved, true)
  } finally {
    electronStub.dialog.showSaveDialog = save
  }
  const [header, row] = fs.readFileSync(out, 'utf8').split('\n')
  assert.equal(header, 'current_path,proposed_path,Title,Year,Edition,IMDb ID,TMDB ID,confidence,issues')
  assert.match(row, /,Inception,2010,,tt1375666,27205,/)
  db.close()
})
