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

test('ipc: the other three types come back as coming soon, never as ready', async () => {
  const { db, invoke } = harness()
  const types = await invoke('media:types')
  assert.deepEqual(
    types.filter(t => t.status !== 'ready').map(t => t.id),
    ['movies', 'tv', 'music']
  )
  db.close()
})

// --- guards ---------------------------------------------------------------

test('ipc: a media type with no scanner behind it cannot be scanned', async () => {
  // The home screen offers no Scan button for these; this is the guard behind
  // that, so a stale renderer cannot start something that does not exist.
  const { db, invoke } = harness()
  const root = tempDir('movies')
  const { library } = await invoke('libraries:add', { mediaType: 'movies', rootPath: root })

  await assert.rejects(() => invoke('library:scan', library.id), /aren't supported yet/)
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
    if (items.length === 2 && items.every(b => b.proposedRelativePath)) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const by = title => items.find(b => b.metadata?.title === title)
  return { library, scanId, root, byTitle: by }
}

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
  assert.deepEqual(type.diffOrder, ['author', 'series', 'location', 'number', 'asin', 'padding', 'title'])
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
