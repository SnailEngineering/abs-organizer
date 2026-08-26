const { ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const scanner = require('./scanner')
const classifier = require('./classifier')
const audnexus = require('./audnexus')
const executor = require('./executor')
const session = require('./session')
const { computeIssues } = require('./issues')
const { preflight } = require('./preflight')
const history = require('./history')
const { diffLocation, parseBookFolder } = require('./structure')
const { compact } = require('./match')
const cacheRepo = require('./db/repo/cache')
const scansRepo = require('./db/repo/scans')
const itemsRepo = require('./db/repo/items')
const movesRepo = require('./db/repo/moves')
const { transaction } = require('./db')

const PROVIDER = 'audnexus'

// How many enriched books to gather before writing them. Each write is an
// indexed UPDATE, so the batch is only about amortising transaction overhead
// on a warm rescan where the cache answers in microseconds — not the workaround
// for whole-file rewrites that the old flush timer was.
const WRITE_BATCH = 25

function registerHandlers(win, db) {
  const cache = cacheRepo.forProvider(db, PROVIDER)

  ipcMain.handle('settings:get', () => session.readSettings(db))
  ipcMain.handle('settings:set', (_, settings) => { session.saveSettings(db, settings); return true })

  ipcMain.handle('dialog:open-folder', async () => {
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })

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

  // Metadata lookups are rate-limited to one per second, so a first scan of a
  // large library takes tens of minutes. Blocking the whole review screen on
  // that meant staring at a progress bar before seeing a single book.
  // Enrichment runs behind the library: results stream in per book, and are
  // written as they arrive so an execute mid-pass sees current proposals.
  let enrichment = null

  function flushEnrichment() {
    if (!enrichment || enrichment.pending.length === 0) return
    const records = enrichment.pending
    enrichment.pending = []
    transaction(db, () => {
      itemsRepo.enrichMany(db, enrichment.scanId, records)
      scansRepo.update(db, enrichment.scanId, enrichment.stats())
    })
  }

  // Refresh entries that were served stale, quietly, after the visible pass
  // is done. The cache is updated but the current scan deliberately is not:
  // changing a proposal under a user who has already approved it would trip
  // preflight's "proposal changed since scan" guard. The refreshed data is
  // there for the next scan.
  async function refreshStale(asins, region) {
    let refreshed = 0
    for (const asin of asins) {
      if (audnexus.isCancelled()) break
      const res = await audnexus.fetchByAsin(asin, region)
      if (res.data) {
        cache.setById(asin, { metadata: audnexus.normalize(res.data) })
        refreshed++
      } else if (res.notFound && res.reason !== 'region_unavailable') {
        cache.setById(asin, { metadata: null, notFound: true, reason: res.reason })
      }
      // A network error leaves the stale entry in place to be retried later.
    }
    return refreshed
  }

  async function runEnrichment(scanId, libraryPath, region, items, carriedOver) {
    let done = 0
    let apiCalls = 0
    let apiErrors = 0
    const staleAsins = new Set()

    enrichment = {
      scanId,
      libraryPath,
      pending: [],
      stats: () => ({
        analysed: done,
        discovered: items.length,
        apiCalls,
        apiErrors,
        status: audnexus.isCancelled() ? 'cancelled' : (done < items.length ? 'enriching' : 'done'),
      }),
    }

    const progress = () => ({
      analysed: done,
      discovered: items.length,
      apiCalls,
      apiErrors,
      cancelled: audnexus.isCancelled(),
      enriching: false,
    })

    for (const item of items) {
      if (audnexus.isCancelled()) break

      const { book, usedApi, lookupError, stale, matchScore } =
        await enrichBook(item, libraryPath, region, carriedOver)
      done++
      if (usedApi) apiCalls++
      if (lookupError) apiErrors++
      if (stale && book.metadata?.asin) staleAsins.add(book.metadata.asin)

      enrichment.pending.push(session.toRecord(book, { matchScore }))
      if (enrichment.pending.length >= WRITE_BATCH) flushEnrichment()

      if (!win.isDestroyed()) {
        win.webContents.send('metadata:book', { book, done, total: items.length })
      }
    }

    const stats = enrichment.stats()
    flushEnrichment()
    scansRepo.update(db, scanId, { ...stats, finishedAt: new Date().toISOString() })
    enrichment = null

    if (!win.isDestroyed()) {
      win.webContents.send('metadata:done', progress())
    }

    // Not awaited: the library is already usable and this only warms the
    // cache for next time.
    if (staleAsins.size > 0 && !audnexus.isCancelled()) {
      refreshStale(staleAsins, region).catch(() => {})
    }
  }

  // Metadata already resolved by the previous scan, keyed by ASIN and by
  // relative path, so a rescan does not re-fetch a book it already knows.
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

  ipcMain.handle('library:scan', async (_, libraryPath) => {
    audnexus.resetCancel()
    const library = session.ensureLibrary(db, libraryPath)
    const region = library.options?.region ?? session.DEFAULT_REGION
    const carriedOver = carryOverFrom(library.id)

    win.webContents.send('scan:progress', { phase: 'scanning', message: 'Walking library…', progress: 0.05 })
    const { books: folders, skipped } = await scanner.scan(libraryPath, {
      onProgress: ({ visited, found }) => {
        win.webContents.send('scan:progress', {
          phase: 'scanning',
          message: `Walking library — ${found} book${found !== 1 ? 's' : ''} in ${visited} folders…`,
          progress: 0.05,
        })
      },
    })

    win.webContents.send('scan:progress', {
      phase: 'classifying',
      message: `Classifying ${folders.length} folders…`,
      progress: 0.5,
    })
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
      // One scan per library at a time, as the single session file allowed.
      // Phase 2 keeps the last three instead.
      scansRepo.removeForLibrary(db, library.id)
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
      return id
    })

    const scan = session.scanSummary(scansRepo.get(db, scanId))

    win.webContents.send('scan:progress', { phase: 'done', message: `${books.length} books found`, progress: 1 })

    // Deliberately not awaited: the renderer gets the library now and the
    // lookups arrive behind it.
    runEnrichment(scanId, libraryPath, region, classified, carriedOver)

    return { total: books.length, books, skipped, scan }
  })

  ipcMain.handle('library:cancel', () => {
    audnexus.cancel()
    flushEnrichment()
    return true
  })

  ipcMain.handle('audnexus:search', async (_, { title, author }) => {
    const { region } = session.readSettings(db)
    return await audnexus.searchTitleMulti(title, author, { region })
  })

  ipcMain.handle('audnexus:fetch-by-asin', async (_, asin) => {
    const { region } = session.readSettings(db)
    return await audnexus.fetchOneByAsin(asin, { region })
  })

  // Apply the edit drawer's overrides on top of a book's existing metadata
  // and work out where it would land. Pure: no write, so it is safe to call
  // on every keystroke for the live preview.
  function computeOverride(bookPath, overrides) {
    const current = session.currentScan(db)
    if (!current) return null
    const { library, scan } = current
    const root = library.rootPath
    const relPath = path.relative(root, bookPath)
    const item = itemsRepo.getByRelPath(db, scan.id, relPath)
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
    return { scanId: scan.id, root, book, merged, rebuilt, diff, proposedRelativePath }
  }

  // Preview only — deliberately does not write. The drawer used to reach for
  // the write-through handler on every debounce tick, so simply opening it and
  // typing mutated the saved proposal, and Cancel left those edits behind while
  // the list still showed the old one.
  ipcMain.handle('proposals:preview', (_, { bookPath, overrides }) => {
    const result = computeOverride(bookPath, overrides)
    if (!result) return null
    return {
      proposedPath: result.rebuilt.proposedPath,
      confidence: result.rebuilt.confidence,
      changed: result.diff.changed,
      diff: result.diff,
    }
  })

  ipcMain.handle('proposals:rebuild', async (_, { bookPath, overrides }) => {
    const result = computeOverride(bookPath, overrides)
    if (!result) return null
    const { scanId, root, book, merged, rebuilt, diff, proposedRelativePath } = result

    // A hand-edited match is an explicit instruction, so any difference it
    // produces counts as a fix — including a title-only rename the automatic
    // pass would have dismissed as cosmetic. It is stored on the item and
    // never written back to the shared metadata cache.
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

  ipcMain.handle('proposals:execute', async (_, approved) => {
    // Commit anything enrichment is still holding, so preflight compares
    // against the proposals the user is actually looking at.
    flushEnrichment()
    const current = session.currentScan(db)
    const libraryPath = current?.library?.rootPath ?? null
    const saved = session.readSession(db)

    const checks = preflight(approved, saved, libraryPath)
    const passing = approved.filter((_, i) => checks[i].ok)
    const batchId = libraryPath && passing.length > 0
      ? executor.planBatch(libraryPath, passing)
      : null

    if (batchId) {
      movesRepo.plan(db, {
        batchId,
        libraryId: current.library.id,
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
      const result = await executor.moveFolder(proposal, libraryPath, batchId)
      results.push(result)
    }

    // Walk the scan forward to match the disk: a moved book gets its new path
    // and loses the problems that were about where it used to be.
    if (current) {
      const { scan } = current
      transaction(db, () => {
        for (const result of results) {
          if (result.status !== 'moved') continue
          const fromRel = path.relative(libraryPath, result.from)
          const toRel = path.relative(libraryPath, result.to)
          itemsRepo.relocate(db, scan.id, fromRel, toRel, { name: path.basename(result.to) })
        }
        itemsRepo.setApproved(db, scan.id, [])
      })

      if (batchId) {
        movesRepo.settle(db, batchId, results.map(r => ({
          fromRel: path.relative(libraryPath, r.from),
          toRel: r.to ? path.relative(libraryPath, r.to) : null,
          status: r.status === 'error' ? 'failed' : r.status,
          reason: r.reason ?? null,
        })))
      }
    }

    return { results, batchId }
  })

  // Export the pending plan so it can be checked outside the app. Reviewing
  // several hundred moves is easier in a spreadsheet than by scrolling, and a
  // record of what was about to happen is worth having before it happens.
  ipcMain.handle('plan:export', async (_, books) => {
    const { libraryPath } = session.readSettings(db)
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
    const rows = [
      ['current_path', 'proposed_path', 'title', 'author', 'series', 'position', 'asin', 'confidence', 'issues'],
      ...books.map(b => [
        b.relativePath,
        b.proposedRelativePath ?? '',
        b.metadata?.title ?? '',
        b.metadata?.authors?.[0] ?? '',
        b.metadata?.seriesName ?? '',
        b.metadata?.seriesPosition ?? '',
        b.metadata?.asin ?? '',
        Math.round((b.confidence ?? 0) * 100) + '%',
        (b.issues ?? []).map(i => i.label).join('; '),
      ]),
    ]
    const csv = rows.map(r => r.map(cell).join(',')).join('\n') + '\n'
    fs.writeFileSync(result.filePath, `# snail-wrangler plan — ${libraryPath ?? ''}\n${csv}`)
    return { saved: true, filePath: result.filePath, count: books.length }
  })

  ipcMain.handle('cache:stats', () => cacheRepo.stats(db, PROVIDER))
  ipcMain.handle('cache:clear', () => { cacheRepo.clear(db, PROVIDER); return true })

  ipcMain.handle('session:get', () => session.readSession(db))
  ipcMain.handle('session:clear', () => session.clearSession(db))
  ipcMain.handle('session:save-approved', (_, approvedPaths) => session.saveApproved(db, approvedPaths))

  // moves.log lives with the library, not with the scan. Reading the path from
  // the scan meant history went blank the moment the scan was cleared —
  // including immediately after an undo, which used to clear it — so a full log
  // on disk reported "no moves have been performed yet".
  function historyLibraryPath() {
    return session.readSettings(db).libraryPath ?? null
  }

  ipcMain.handle('history:list', () => history.listBatches(historyLibraryPath()))

  ipcMain.handle('history:plan-undo', (_, batchId) => history.planUndo(historyLibraryPath(), batchId))

  ipcMain.handle('history:undo', (_, batchId) => {
    const libraryPath = historyLibraryPath()
    if (!libraryPath) return []
    const results = history.executeUndo(libraryPath, batchId)

    // Walk the scan back to match the disk rather than discarding it. A rescan
    // of a large library is expensive, and throwing one away as the price of
    // undo made undo something to avoid.
    const current = session.currentScan(db)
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
      movesRepo.recordBatch(db, { batchId: undoBatch, libraryId: current.library.id, reverses: batchId })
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
