const { ipcMain, dialog, nativeTheme } = require('electron')
const path = require('path')
const fs = require('fs')
const scanner = require('./scanner')
const classifier = require('./media/audiobooks/classifier')
const audiobookDetect = require('./media/audiobooks/detect')
const audnexus = require('./media/audiobooks/audnexus')
const executor = require('./executor')
const session = require('./session')
const filters = require('./filters')
const { computeIssues } = require('./media/audiobooks/issues')
const { preflight } = require('./preflight')
const history = require('./history')
const { diffLocation, parseBookFolder } = require('./structure')
const { compact } = require('./match')
const { findDuplicates } = require('../shared/duplicates.mjs')
const { backgroundFor } = require('../shared/theme.mjs')
const mediaTypes = require('./media/types')
const cacheRepo = require('./db/repo/cache')
const scansRepo = require('./db/repo/scans')
const itemsRepo = require('./db/repo/items')
const movesRepo = require('./db/repo/moves')
const { transaction } = require('./db')

const PROVIDER = 'audnexus'

// How many enriched books to gather before writing them. Each write is an
// indexed UPDATE, so the batch is only about amortising transaction overhead
// on a warm rescan where the cache answers in microseconds.
const WRITE_BATCH = 25

// How many past scans a library keeps. A scan is a full copy of the library's
// state; three is enough that a rescan which turns out worse than the one it
// replaced is recoverable, and bounded enough not to matter.
const KEEP_SCANS = 3

function registerHandlers(win, db) {
  const cache = cacheRepo.forProvider(db, PROVIDER)

  // Scans are per library and run independently: starting or cancelling one
  // must not touch another library's. Keyed by library id.
  const enrichments = new Map()

  // A scan belongs to exactly one library, and every path in it is relative to
  // that library's root — so the root has to be looked up, never assumed.
  function scanLibrary(scanId) {
    const scan = scansRepo.get(db, scanId)
    if (!scan) throw new Error(`no scan ${scanId}`)
    const library = session.libraryOr(db, scan.libraryId)
    if (!library) throw new Error(`scan ${scanId} has no library`)
    return library
  }

  const toRelative = (root, paths) =>
    (paths ?? []).map(p => session.relativeWithin(root, p)).filter(Boolean)

  // --- settings and libraries ---------------------------------------------

  ipcMain.handle('settings:get', () => session.globalSettings(db))
  ipcMain.handle('settings:set', (_, patch) => {
    const settings = session.saveGlobalSettings(db, patch)
    // The window's own background is what paints before the renderer has a
    // frame. Leaving it behind means the next launch flashes the old theme.
    if (!win.isDestroyed()) {
      win.setBackgroundColor(backgroundFor(settings.theme, nativeTheme.shouldUseDarkColors))
    }
    return settings
  })

  ipcMain.handle('media:types', () => session.mediaTypeList())

  ipcMain.handle('libraries:list', () => session.listLibraries(db))
  ipcMain.handle('libraries:active', () => session.activeLibrary(db))

  // The home screen, in one call: every library with the numbers its card
  // shows. A scan in flight is known here and nowhere else, so the state pill
  // has to be told about it rather than reading it back out of the database.
  ipcMain.handle('libraries:cards', () =>
    session.libraryCards(db, { isScanning: id => enrichments.has(id) }))

  ipcMain.handle('libraries:ensure', (_, { rootPath, mediaType, options } = {}) =>
    session.ensureLibrary(db, rootPath, { mediaType, options }))
  ipcMain.handle('libraries:update', (_, libraryId, patch) => session.updateLibrary(db, libraryId, patch))
  ipcMain.handle('libraries:set-active', (_, libraryId) => {
    session.setActive(db, libraryId)
    return session.activeLibrary(db)
  })

  // What the add-library flow needs to know about a folder before it will
  // accept it. A root that is already a library is reported, never refused:
  // two media types can legitimately share one, and pointing the flow at a
  // root it already has opens that library instead of forking a second.
  function inspectRoot(rootPath, mediaType) {
    const target = String(rootPath ?? '').trim()
    if (!target) return { ok: false, reason: 'Choose a folder.' }

    try {
      if (!fs.statSync(target).isDirectory()) {
        return { ok: false, reason: 'That path is a file, not a folder.' }
      }
      fs.accessSync(target, fs.constants.R_OK)
    } catch (err) {
      return {
        ok: false,
        reason: err.code === 'ENOENT'
          ? "That folder doesn't exist — if it lives on a NAS, check it is mounted."
          : `That folder can't be read (${err.code}).`,
      }
    }

    const sharing = session.listLibraries(db).filter(l => l.rootPath === target)
    const same = sharing.find(l => l.mediaType === mediaType) ?? null
    return {
      ok: true,
      existing: same,
      alsoHere: sharing.filter(l => l.mediaType !== mediaType),
    }
  }

  ipcMain.handle('libraries:inspect-root', (_, rootPath, mediaType) => inspectRoot(rootPath, mediaType))

  ipcMain.handle('libraries:add', (_, { mediaType, rootPath, name, options } = {}) => {
    const check = inspectRoot(rootPath, mediaType)
    if (!check.ok) throw new Error(check.reason)
    return session.addLibrary(db, { mediaType, rootPath: String(rootPath).trim(), name, options })
  })

  // Never touches a file on disk. The confirmation in the UI says so, and this
  // is where that promise has to hold.
  ipcMain.handle('libraries:remove', (_, libraryId) => {
    const run = enrichments.get(libraryId)
    if (run) run.cancelled = true
    return session.removeLibrary(db, libraryId)
  })

  ipcMain.handle('dialog:open-folder', async () => {
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })

  // --- enrichment ---------------------------------------------------------

  // Turn one scanned folder into a full book record: metadata lookup,
  // proposed destination, structural diff and issues.
  async function enrichBook(item, libraryPath, region, carriedOver) {
    const cached = (item.asin && carriedOver.get(item.asin)) || carriedOver.get(item.relativePath) || null

    let metadata = cached
    let lookupError = null
    let matchScore = cached ? 1 : 0
    let usedApi = false

    let stale = false
    if (!metadata) {
      const res = await audnexus.fetchMetadata(item, cache, { region })
      metadata = res.metadata
      lookupError = res.error
      matchScore = res.matchScore ?? 0
      usedApi = !!metadata && !res.fromCache
      stale = !!res.stale
    }

    if (metadata) {
      let proposal = audnexus.buildProposal(item, metadata, libraryPath, { matchScore })
      let proposedRelativePath = path.relative(libraryPath, proposal.proposedPath)
      let diff = diffLocation(item.relativePath, proposedRelativePath)

      // Both the short title and the full official one are legitimate names.
      // If the folder already uses either, keep what it has rather than
      // renaming it to the other — the job is fixing bad names, not churning
      // good ones. "The Lion: Son of the Forest" should not become "The Lion".
      if (diff.title) {
        const current = parseBookFolder(item.folderName).title
        const accepted = audnexus.acceptableTitles(metadata)
          .some(t => compact(t) === compact(current))
        if (accepted) {
          proposal = audnexus.buildProposal(item, metadata, libraryPath, { matchScore, keepTitle: current })
          proposedRelativePath = path.relative(libraryPath, proposal.proposedPath)
          diff = diffLocation(item.relativePath, proposedRelativePath)
        }
      }
      return {
        stale,
        matchScore,
        book: {
          ...proposal,
          proposedRelativePath,
          diff,
          // Any difference is offerable; `structural` is what separates a
          // misplaced book from a cosmetic one. Cosmetic changes stay out of
          // the issue counts and out of bulk selection, but the user can still
          // see the proposed name and approve it — suppressing them entirely
          // made title cleanup impossible except one book at a time.
          changed: diff.changed,
          structural: diff.structural,
          cosmetic: diff.cosmetic,
          issues: computeIssues(item, metadata, diff),
          lookupError: null,
          pending: false,
        },
        usedApi,
        lookupError: null,
      }
    }

    const issues = computeIssues(item, null)
    if (lookupError) {
      issues.push({ code: 'lookup_error', label: `Lookup failed: ${lookupError}`, severity: 'error' })
    }
    return {
      stale: false,
      matchScore: 0,
      book: {
        ...item,
        metadata: null,
        proposedPath: null,
        proposedRelativePath: null,
        confidence: 0,
        changed: false,
        cosmetic: false,
        diff: null,
        issues,
        lookupError,
        pending: false,
      },
      usedApi: false,
      lookupError,
    }
  }

  function flush(run) {
    if (!run || run.pending.length === 0) return
    const records = run.pending
    run.pending = []
    transaction(db, () => {
      itemsRepo.enrichMany(db, run.scanId, records)
      scansRepo.update(db, run.scanId, run.stats())
    })
  }

  // Refresh entries that were served stale, quietly, after the visible pass is
  // done. The cache is updated but the current scan deliberately is not:
  // changing a proposal under a user who has already approved it would trip
  // preflight's "proposal changed since scan" guard. The refreshed data is
  // there for the next scan.
  async function refreshStale(run, asins, region) {
    for (const asin of asins) {
      if (run.cancelled) break
      const res = await audnexus.fetchByAsin(asin, region)
      if (res.data) {
        cache.setById(asin, { metadata: audnexus.normalize(res.data) })
      } else if (res.notFound && res.reason !== 'region_unavailable') {
        cache.setById(asin, { metadata: null, notFound: true, reason: res.reason })
      }
      // A network error leaves the stale entry in place to be retried later.
    }
  }

  // Metadata lookups are rate-limited to one per second, so a first scan of a
  // large library takes tens of minutes. Blocking the whole review screen on
  // that meant staring at a progress bar before seeing a single book, so
  // enrichment runs behind the library: results stream in per book and are
  // written as they arrive.
  async function runEnrichment(run, items, carriedOver) {
    const { libraryId, scanId, libraryPath, region } = run
    let done = 0
    let apiCalls = 0
    let apiErrors = 0
    const staleAsins = new Set()

    run.pending = []
    run.stats = () => ({
      analysed: done,
      discovered: items.length,
      apiCalls,
      apiErrors,
      status: run.cancelled ? 'cancelled' : (done < items.length ? 'enriching' : 'done'),
    })
    const progress = () => ({
      analysed: done,
      discovered: items.length,
      apiCalls,
      apiErrors,
      cancelled: run.cancelled,
      enriching: false,
    })

    for (const item of items) {
      if (run.cancelled) break

      const { book, usedApi, lookupError, stale, matchScore } =
        await enrichBook(item, libraryPath, region, carriedOver)
      done++
      if (usedApi) apiCalls++
      if (lookupError) apiErrors++
      if (stale && book.metadata?.asin) staleAsins.add(book.metadata.asin)

      run.pending.push(session.toRecord(book, { matchScore }))
      if (run.pending.length >= WRITE_BATCH) flush(run)

      if (!win.isDestroyed()) {
        win.webContents.send('metadata:book', { libraryId, scanId, book, done, total: items.length })
      }
    }

    flush(run)
    scansRepo.update(db, scanId, { ...run.stats(), finishedAt: new Date().toISOString() })
    scansRepo.prune(db, libraryId, KEEP_SCANS)
    if (enrichments.get(libraryId) === run) enrichments.delete(libraryId)

    if (!win.isDestroyed()) {
      win.webContents.send('metadata:done', { libraryId, scanId, ...progress() })
    }

    // Not awaited: the library is already usable and this only warms the cache
    // for next time.
    if (staleAsins.size > 0 && !run.cancelled) {
      refreshStale(run, staleAsins, region).catch(() => {})
    }
  }

  // Metadata already resolved by a previous scan of this library, keyed by
  // ASIN and by relative path, so a rescan does not re-fetch a known book.
  function carryOverFrom(libraryId) {
    const previous = scansRepo.latest(db, libraryId)
    const carried = new Map()
    if (!previous) return carried
    for (const item of itemsRepo.listForScan(db, previous.id)) {
      if (!item.metadata) continue
      if (item.metadata.asin) carried.set(item.metadata.asin, item.metadata)
      if (item.externalId) carried.set(item.externalId, item.metadata)
      carried.set(item.relPath, item.metadata)
    }
    return carried
  }

  // --- scanning -----------------------------------------------------------

  ipcMain.handle('library:scan', async (_, libraryId) => {
    const library = session.libraryOr(db, libraryId)
    if (!library) throw new Error('no library to scan')
    // A type whose phase has not landed has no scanner to run. The home screen
    // renders it as "coming soon" and offers no Scan button; this is the guard
    // behind that, so a stale renderer cannot start something that isn't there.
    if (!mediaTypes.isReady(library.mediaType)) {
      throw new Error(`${mediaTypes.get(library.mediaType)?.label ?? library.mediaType} libraries aren't supported yet`)
    }

    // Only this library's lookups are stopped — another library's scan is none
    // of this one's business.
    const running = enrichments.get(library.id)
    if (running) running.cancelled = true

    const libraryPath = library.rootPath
    const region = library.options?.region ?? session.DEFAULT_REGION
    const carriedOver = carryOverFrom(library.id)
    const previous = scansRepo.latest(db, library.id)

    audnexus.resetCancel()

    const progress = (phase, message, value) =>
      win.webContents.send('scan:progress', { libraryId: library.id, phase, message, progress: value })

    progress('scanning', 'Walking library…', 0.05)
    const { items: folders, skipped } = await scanner.scan(libraryPath, {
      detectItem: audiobookDetect.detectItem,
      onProgress: ({ visited, found }) => {
        progress('scanning', `Walking library — ${found} book${found !== 1 ? 's' : ''} in ${visited} folders…`, 0.05)
      },
    })

    progress('classifying', `Classifying ${folders.length} folders…`, 0.5)
    const classified = classifier.classifyAll(folders)

    // Every book starts as a placeholder so the library is browsable at once.
    const books = classified.map(item => ({
      ...item,
      metadata: null,
      proposedPath: null,
      proposedRelativePath: null,
      confidence: 0,
      changed: false,
      cosmetic: false,
      diff: null,
      issues: computeIssues(item, null),
      lookupError: null,
      pending: true,
    }))

    const startedAt = new Date().toISOString()
    const scanId = transaction(db, () => {
      const id = scansRepo.start(db, library.id, {
        startedAt,
        status: books.length > 0 ? 'enriching' : 'done',
        discovered: books.length,
      })
      itemsRepo.insertMany(db, {
        libraryId: library.id,
        scanId: id,
        items: books.map(book => ({
          ...session.toRecord(book),
          name: book.folderName,
          depth: book.depth,
          kind: 'folder',
          classification: book.classification,
          extra: {
            ...(book.notInAuthorFolder ? { notInAuthorFolder: true } : {}),
            ...(book.multiDisc ? { multiDisc: true, discCount: book.discCount ?? null } : {}),
          },
        })),
      })
      scansRepo.addSkipped(db, id, skipped)
      // A selection made over a long review survives the rescan that follows
      // it. Preflight re-checks every proposal at execute time, so a carried
      // approval can never move something the user did not confirm.
      if (previous) itemsRepo.carryApprovals(db, previous.id, id)
      return id
    })

    progress('done', `${books.length} books found`, 1)

    const run = {
      libraryId: library.id, scanId, libraryPath, region,
      cancelled: false, pending: [], stats: () => ({}),
    }
    enrichments.set(library.id, run)

    // Deliberately not awaited: the renderer gets the library now and the
    // lookups arrive behind it.
    runEnrichment(run, classified, carriedOver)

    return session.describeScan(db, library.id)
  })

  ipcMain.handle('library:cancel', (_, libraryId) => {
    const library = session.libraryOr(db, libraryId)
    const run = library && enrichments.get(library.id)
    if (run) {
      run.cancelled = true
      flush(run)
    }
    // The rate limiter and any request already in flight are process-wide.
    audnexus.cancel()
    return true
  })

  // --- reading the current scan -------------------------------------------

  ipcMain.handle('scan:current', (_, libraryId) => session.describeScan(db, libraryId))
  ipcMain.handle('scan:clear', (_, libraryId) => session.clearScans(db, libraryId))

  ipcMain.handle('items:filters', () => filters.describe())
  ipcMain.handle('items:counts', (_, scanId) => itemsRepo.counts(db, scanId))

  ipcMain.handle('items:page', (_, scanId, options) => {
    const root = scanLibrary(scanId).rootPath
    const { items, total, offset } = itemsRepo.page(db, scanId, options)
    return { items: items.map(item => session.toBook(root, item)), total, offset }
  })

  ipcMain.handle('items:action-counts', (_, scanId, options) => {
    const root = scanLibrary(scanId).rootPath
    return {
      ...itemsRepo.actionCounts(db, scanId, { ...options, exclude: toRelative(root, options?.exclude) }),
      approved: itemsRepo.approvedCount(db, scanId),
    }
  })

  ipcMain.handle('items:approve', (_, scanId, bookPath, approved) => {
    const relPath = session.relativeWithin(scanLibrary(scanId).rootPath, bookPath)
    if (!relPath) return false
    itemsRepo.setApprovedOne(db, scanId, relPath, approved)
    return true
  })

  ipcMain.handle('items:approve-matching', (_, scanId, options) => {
    const root = scanLibrary(scanId).rootPath
    return itemsRepo.approveMatching(db, scanId, { ...options, exclude: toRelative(root, options?.exclude) })
  })

  ipcMain.handle('items:approved', (_, scanId) => {
    const root = scanLibrary(scanId).rootPath
    return itemsRepo.listApprovedItems(db, scanId).map(item => session.toBook(root, item))
  })

  // Duplicate grouping is scan-wide by nature — the second copy of a book is
  // rarely on the same page as the first — so it runs here over the whole scan
  // and returns only the groups.
  ipcMain.handle('items:duplicates', (_, scanId) => {
    const root = scanLibrary(scanId).rootPath
    const candidates = itemsRepo.listForGrouping(db, scanId).map(item => ({
      path: path.join(root, item.relPath),
      relativePath: item.relPath,
      folderName: item.name,
      asin: item.externalId,
      metadata: item.metadata,
      diff: item.diff,
      pending: item.pending,
    }))
    return [...findDuplicates(candidates).values()].map(group => ({
      key: group.key,
      suggested: group.suggested,
      books: group.books.map(b => ({ path: b.path, relativePath: b.relativePath })),
    }))
  })

  // --- lookups and edits ---------------------------------------------------

  const regionOf = libraryId =>
    session.libraryOr(db, libraryId)?.options?.region ?? session.DEFAULT_REGION

  ipcMain.handle('audnexus:search', async (_, { libraryId, title, author }) =>
    audnexus.searchTitleMulti(title, author, { region: regionOf(libraryId) }))

  ipcMain.handle('audnexus:fetch-by-asin', async (_, { libraryId, asin }) =>
    audnexus.fetchOneByAsin(asin, { region: regionOf(libraryId) }))

  // Apply the edit drawer's overrides on top of a book's existing metadata and
  // work out where it would land. Pure: no write, so it is safe to call on
  // every keystroke for the live preview.
  function computeOverride(scanId, bookPath, overrides) {
    const root = scanLibrary(scanId).rootPath
    const relPath = session.relativeWithin(root, bookPath)
    if (!relPath) return null
    const item = itemsRepo.getByRelPath(db, scanId, relPath)
    if (!item) return null
    const book = session.toBook(root, item)

    const merged = {
      asin: overrides.asin ?? book.metadata?.asin ?? null,
      title: overrides.title ?? book.metadata?.title ?? book.folderName,
      authors: overrides.author
        ? [overrides.author]
        : (book.metadata?.authors ?? []),
      seriesName: overrides.seriesName !== undefined
        ? (overrides.seriesName || null)
        : book.metadata?.seriesName ?? null,
      seriesPosition: overrides.seriesPosition !== undefined
        ? (overrides.seriesPosition === '' ? null : overrides.seriesPosition)
        : book.metadata?.seriesPosition ?? null,
      coverUrl: overrides.coverUrl ?? book.metadata?.coverUrl ?? null,
    }

    const rebuilt = audnexus.buildProposal(book, merged, root)
    const proposedRelativePath = path.relative(root, rebuilt.proposedPath)
    const diff = diffLocation(book.relativePath, proposedRelativePath)
    return { root, book, merged, rebuilt, diff, proposedRelativePath }
  }

  // Preview only — deliberately does not write. The drawer used to reach for
  // the write-through handler on every debounce tick, so simply opening it and
  // typing mutated the saved proposal, and Cancel left those edits behind while
  // the list still showed the old one.
  ipcMain.handle('proposals:preview', (_, { scanId, bookPath, overrides }) => {
    const result = computeOverride(scanId, bookPath, overrides)
    if (!result) return null
    return {
      proposedPath: result.rebuilt.proposedPath,
      confidence: result.rebuilt.confidence,
      changed: result.diff.changed,
      diff: result.diff,
    }
  })

  ipcMain.handle('proposals:rebuild', (_, { scanId, bookPath, overrides }) => {
    const result = computeOverride(scanId, bookPath, overrides)
    if (!result) return null
    const { root, book, merged, rebuilt, diff, proposedRelativePath } = result

    // A hand-edited match is an explicit instruction, so any difference it
    // produces counts as a fix — including a title-only rename the automatic
    // pass would have dismissed as cosmetic. It is stored on the item and never
    // written back to the shared metadata cache.
    const updated = itemsRepo.applyEdit(db, scanId, book.relativePath, {
      externalId: merged.asin ?? null,
      metadata: merged,
      confidence: rebuilt.confidence,
      proposedRelPath: proposedRelativePath,
      diff,
      structural: diff.structural,
      cosmetic: false,
    })
    return updated ? session.toBook(root, updated) : null
  })

  // --- executing ----------------------------------------------------------

  ipcMain.handle('proposals:execute', async (_, { scanId, approved }) => {
    const library = scanLibrary(scanId)
    const libraryPath = library.rootPath

    // Commit anything enrichment is still holding, so preflight compares
    // against the proposals the user is actually looking at.
    flush(enrichments.get(library.id))

    // What the database currently believes, for exactly the books being
    // executed. Preflight rejects any whose proposal has moved on since the
    // user confirmed it.
    const trusted = {
      items: itemsRepo.listApprovedItems(db, scanId).map(item => session.toBook(libraryPath, item)),
    }

    const checks = preflight(approved, trusted, libraryPath, {
      looksLikeItemFolder: audiobookDetect.looksLikeItemFolder,
    })
    const passing = approved.filter((_, i) => checks[i].ok)
    const batchId = passing.length > 0 ? executor.planBatch(libraryPath, passing) : null

    if (batchId) {
      movesRepo.plan(db, {
        batchId,
        libraryId: library.id,
        moves: passing.map(p => ({
          fromRel: path.relative(libraryPath, p.path),
          toRel: path.relative(libraryPath, p.proposedPath),
        })),
      })
    }

    const results = []
    for (let i = 0; i < approved.length; i++) {
      const proposal = approved[i]
      win.webContents.send('execute:progress', {
        current: i + 1,
        total: approved.length,
        from: proposal.path,
        to: proposal.proposedPath,
      })
      if (!checks[i].ok) {
        results.push({
          from: proposal.path,
          to: proposal.proposedPath ?? null,
          status: 'error',
          reason: checks[i].reason,
        })
        continue
      }
      results.push(await executor.moveFolder(proposal, libraryPath, batchId))
    }

    // Walk the scan forward to match the disk: a moved book gets its new path
    // and loses the problems that were about where it used to be.
    transaction(db, () => {
      for (const result of results) {
        if (result.status !== 'moved') continue
        itemsRepo.relocate(
          db, scanId,
          path.relative(libraryPath, result.from),
          path.relative(libraryPath, result.to),
          { name: path.basename(result.to) }
        )
      }
      itemsRepo.setApproved(db, scanId, [])
    })

    if (batchId) {
      movesRepo.settle(db, batchId, results.map(r => ({
        fromRel: path.relative(libraryPath, r.from),
        toRel: r.to ? path.relative(libraryPath, r.to) : null,
        status: r.status === 'error' ? 'failed' : r.status,
        reason: r.reason ?? null,
      })))
    }

    return { results, batchId }
  })

  // --- plan export ---------------------------------------------------------

  // Reviewing several hundred moves is easier in a spreadsheet than by
  // scrolling, and a record of what was about to happen is worth having before
  // it happens. Built here rather than in the renderer, which no longer holds
  // the rows.
  ipcMain.handle('plan:export', async (_, { scanId, filter, query, exclude }) => {
    const libraryPath = scanLibrary(scanId).rootPath
    const excluded = new Set(toRelative(libraryPath, exclude))

    const offerable = itemsRepo.page(db, scanId, { filter, query, limit: Number.MAX_SAFE_INTEGER })
      .items
      .filter(i => !excluded.has(i.relPath) && i.diff?.changed && i.proposedRelPath)

    // What the user has selected, if anything; otherwise everything the current
    // filter offers to fix.
    const selected = offerable.filter(i => i.approved)
    const rows = selected.length > 0 ? selected : offerable

    const stamp = new Date().toISOString().slice(0, 10)
    const result = await dialog.showSaveDialog(win, {
      title: 'Export move plan',
      defaultPath: `snail-wrangler-plan-${stamp}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (result.canceled || !result.filePath) return { saved: false }

    const cell = v => {
      const s = v == null ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const table = [
      ['current_path', 'proposed_path', 'title', 'author', 'series', 'position', 'asin', 'confidence', 'issues'],
      ...rows.map(i => [
        i.relPath,
        i.proposedRelPath ?? '',
        i.metadata?.title ?? '',
        i.metadata?.authors?.[0] ?? '',
        i.metadata?.seriesName ?? '',
        i.metadata?.seriesPosition ?? '',
        i.metadata?.asin ?? '',
        Math.round((i.confidence ?? 0) * 100) + '%',
        (i.issues ?? []).map(x => x.label).join('; '),
      ]),
    ]
    const csv = table.map(r => r.map(cell).join(',')).join('\n') + '\n'
    fs.writeFileSync(result.filePath, `# snail-wrangler plan — ${libraryPath}\n${csv}`)
    return { saved: true, filePath: result.filePath, count: rows.length }
  })

  // --- cache ---------------------------------------------------------------

  // The cache is namespaced by provider, and which provider a library uses is
  // a property of its media type — so clearing one library's cache leaves
  // another type's lookups alone.
  const providerFor = libraryId => {
    const library = session.libraryOr(db, libraryId)
    return mediaTypes.get(library?.mediaType)?.provider ?? PROVIDER
  }

  ipcMain.handle('cache:stats', (_, libraryId) => cacheRepo.stats(db, providerFor(libraryId)))
  ipcMain.handle('cache:clear', (_, libraryId) => { cacheRepo.clear(db, providerFor(libraryId)); return true })

  // --- history -------------------------------------------------------------

  // moves.log lives with the library, not with the scan. Reading the path from
  // the scan meant history went blank the moment the scan was cleared —
  // including immediately after an undo, which used to clear it — so a full log
  // on disk reported "no moves have been performed yet".
  ipcMain.handle('history:list', (_, libraryId) => {
    const library = session.libraryOr(db, libraryId)
    return library ? history.listBatches(library.rootPath) : []
  })

  ipcMain.handle('history:plan-undo', (_, libraryId, batchId) => {
    const library = session.libraryOr(db, libraryId)
    return library ? history.planUndo(library.rootPath, batchId) : []
  })

  ipcMain.handle('history:undo', (_, libraryId, batchId) => {
    const library = session.libraryOr(db, libraryId)
    if (!library) return []
    const libraryPath = library.rootPath
    const results = history.executeUndo(libraryPath, batchId)

    // Walk the scan back to match the disk rather than discarding it. A rescan
    // of a large library is expensive, and throwing one away as the price of
    // undo made undo something to avoid.
    const current = session.currentScan(db, library.id)
    const undone = results.filter(r => r.status === 'undone')
    if (current && undone.length > 0) {
      transaction(db, () => {
        for (const r of undone) {
          itemsRepo.relocate(
            db, current.scan.id,
            path.relative(libraryPath, r.undoFrom),
            path.relative(libraryPath, r.undoTo),
            {
              name: path.basename(r.undoTo),
              // The book is back where it started, so whatever was wrong with
              // its location is wrong again. A rescan re-derives the detail.
              issues: [{ code: 'stale', label: 'Re-scan to re-check', severity: 'info' }],
            }
          )
        }
      })

      // The log settles the original move as `undone` so it stops counting as
      // reversible, then records the reversal under its own batch. The mirror
      // follows both halves.
      movesRepo.settle(db, batchId, undone.map(r => ({
        fromRel: path.relative(libraryPath, r.entry.from),
        toRel: path.relative(libraryPath, r.entry.to),
        status: 'undone',
      })))

      const undoBatch = `undo-${batchId}`
      movesRepo.recordBatch(db, { batchId: undoBatch, libraryId: library.id, reverses: batchId })
      movesRepo.settle(db, undoBatch, undone.map(r => ({
        fromRel: path.relative(libraryPath, r.undoFrom),
        toRel: path.relative(libraryPath, r.undoTo),
        status: 'undone',
      })))
    }

    return results
  })
}

module.exports = { registerHandlers }
