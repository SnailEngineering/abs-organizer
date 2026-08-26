const { ipcMain, dialog, app } = require('electron')
const path = require('path')
const fs = require('fs')
const scanner = require('./scanner')
const classifier = require('./classifier')
const audnexus = require('./audnexus')
const executor = require('./executor')
const store = require('./store')
const { computeIssues } = require('./issues')
const { extractAsin } = require('./scanner')
const { preflight } = require('./preflight')
const metadataCache = require('./metadata-cache')
const history = require('./history')
const { diffLocation, parseBookFolder } = require('./structure')
const { compact } = require('./match')

const SETTINGS_PATH = path.join(app.getPath('userData'), 'settings.json')
const DEFAULT_SETTINGS = { libraryPath: '/Volumes/CoyoteLake/Audiobooks', region: 'us' }

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function saveSettings(settings) {
  fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true })
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2))
}

function registerHandlers(win) {
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:set', (_, settings) => { saveSettings(settings); return true })

  ipcMain.handle('dialog:open-folder', async () => {
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })

  // Turn one scanned folder into a full book record: metadata lookup,
  // proposed destination, structural diff and issues.
  async function enrichBook(item, libraryPath, region, sessionCache) {
    const cached = (item.asin && sessionCache.get(item.asin)) || sessionCache.get(item.path) || null

    let metadata = cached
    let lookupError = null
    let matchScore = cached ? 1 : 0
    let usedApi = false

    let stale = false
    if (!metadata) {
      const res = await audnexus.fetchMetadata(item, metadataCache, { region })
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
  // Enrichment now runs behind the library: results stream in per book, and
  // the session is flushed periodically so an execute mid-pass sees current
  // proposals.
  let enrichment = null

  // The session holds every book, so writing it costs a full rewrite of a
  // multi-megabyte file. Flushing every twenty books meant roughly fifty-five
  // rewrites for a thousand-book library — and on a warm rescan, where the
  // cache answers in seconds, all fifty-five landed at once.
  //
  // Time-based instead. The session is derivable: if the process dies, a
  // rescan rebuilds it from the metadata cache in a few seconds, so a few
  // seconds of unflushed progress is the right thing to risk to avoid the
  // write amplification. The pending cap is a memory bound, not a durability
  // one, and an execute always flushes first regardless.
  const FLUSH_INTERVAL_MS = 3000
  const FLUSH_MAX_PENDING = 250

  function flushSession() {
    if (!enrichment || enrichment.pendingWrites.size === 0) return
    const session = store.readSession()
    if (!session?.books) return
    const updates = enrichment.pendingWrites
    store.writeSession({
      ...session,
      books: session.books.map(b => updates.get(b.path) ?? b),
      scan: { ...(session.scan ?? {}), ...enrichment.stats() },
    })
    updates.clear()
    enrichment.lastFlushAt = Date.now()
    enrichment.flushes++
  }

  function maybeFlushSession() {
    if (!enrichment) return
    const due = Date.now() - enrichment.lastFlushAt >= FLUSH_INTERVAL_MS
    if (due || enrichment.pendingWrites.size >= FLUSH_MAX_PENDING) flushSession()
  }

  // Refresh entries that were served stale, quietly, after the visible pass
  // is done. The cache is updated but the current session deliberately is
  // not: changing a proposal under a user who has already approved it would
  // trip preflight's "proposal changed since scan" guard. The refreshed data
  // is there for the next scan.
  async function refreshStale(asins, region) {
    let refreshed = 0
    for (const asin of asins) {
      if (audnexus.isCancelled()) break
      const res = await audnexus.fetchByAsin(asin, region)
      if (res.data) {
        metadataCache.setByAsin(asin, { metadata: audnexus.normalize(res.data) })
        refreshed++
      } else if (res.notFound && res.reason !== 'region_unavailable') {
        metadataCache.setByAsin(asin, { metadata: null, notFound: true, reason: res.reason })
      }
      // A network error leaves the stale entry in place to be retried later.
    }
    if (refreshed > 0) metadataCache.save()
    return refreshed
  }

  async function runEnrichment(libraryPath, region, items, sessionCache) {
    let done = 0
    let apiCalls = 0
    let apiErrors = 0
    const staleAsins = new Set()

    enrichment = {
      libraryPath,
      pendingWrites: new Map(),
      lastFlushAt: Date.now(),
      flushes: 0,
      stats: () => ({
        analysed: done,
        discovered: items.length,
        apiCalls,
        apiErrors,
        cancelled: audnexus.isCancelled(),
        enriching: done < items.length && !audnexus.isCancelled(),
      }),
    }

    for (const item of items) {
      if (audnexus.isCancelled()) break

      const { book, usedApi, lookupError, stale } = await enrichBook(item, libraryPath, region, sessionCache)
      done++
      if (usedApi) apiCalls++
      if (lookupError) apiErrors++
      if (stale && book.metadata?.asin) staleAsins.add(book.metadata.asin)

      enrichment.pendingWrites.set(book.path, book)
      if (!win.isDestroyed()) {
        win.webContents.send('metadata:book', { book, done, total: items.length })
      }
      maybeFlushSession()
    }

    metadataCache.save()
    const stats = enrichment.stats()
    flushSession()
    enrichment = null

    if (!win.isDestroyed()) {
      win.webContents.send('metadata:done', { ...stats, enriching: false })
    }

    // Not awaited: the library is already usable and this only warms the
    // cache for next time.
    if (staleAsins.size > 0 && !audnexus.isCancelled()) {
      refreshStale(staleAsins, region).catch(() => {})
    }
  }

  ipcMain.handle('library:scan', async (_, libraryPath) => {
    audnexus.resetCancel()
    const { region } = loadSettings()

    // Reuse metadata already resolved in the previous session, keyed by ASIN
    // and by original path, so a rescan does not re-fetch a known book.
    const existingSession = store.readSession()
    const sessionCache = new Map()
    if (existingSession?.books) {
      for (const b of existingSession.books) {
        if (b.metadata?.asin) sessionCache.set(b.metadata.asin, b.metadata)
        if (b.asin && b.metadata) sessionCache.set(b.asin, b.metadata)
        if (b.path && b.metadata) sessionCache.set(b.path, b.metadata)
      }
    }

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

    const scan = {
      cancelled: false,
      enriching: books.length > 0,
      analysed: 0,
      discovered: books.length,
      apiCalls: 0,
      apiErrors: 0,
      completedAt: new Date().toISOString(),
    }

    store.writeSession({
      libraryPath,
      scannedAt: scan.completedAt,
      total: books.length,
      books,
      skipped,
      scan,
      approvedPaths: [],
    })

    win.webContents.send('scan:progress', { phase: 'done', message: `${books.length} books found`, progress: 1 })

    // Deliberately not awaited: the renderer gets the library now and the
    // lookups arrive behind it.
    runEnrichment(libraryPath, region, classified, sessionCache)

    return { total: books.length, books, skipped, scan }
  })

  ipcMain.handle('library:cancel', () => {
    audnexus.cancel()
    flushSession()
    return true
  })

  ipcMain.handle('audnexus:search', async (_, { title, author }) => {
    const { region } = loadSettings()
    return await audnexus.searchTitleMulti(title, author, { region })
  })

  ipcMain.handle('audnexus:fetch-by-asin', async (_, asin) => {
    const { region } = loadSettings()
    return await audnexus.fetchOneByAsin(asin, { region })
  })

  // Apply the edit drawer's overrides on top of a book's existing metadata
  // and work out where it would land. Pure: no session write, so it is safe
  // to call on every keystroke for the live preview.
  function computeOverride(session, bookPath, overrides) {
    const book = session?.books?.find(b => b.path === bookPath)
    if (!book) return null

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

    const rebuilt = audnexus.buildProposal(book, merged, session.libraryPath)
    const proposedRelativePath = path.relative(session.libraryPath, rebuilt.proposedPath)
    const diff = diffLocation(book.relativePath, proposedRelativePath)
    return { book, merged, rebuilt, diff, proposedRelativePath }
  }

  // Preview only — deliberately does not touch the session. The drawer used
  // to reach for the write-through handler on every debounce tick, so simply
  // opening it and typing mutated the saved proposal, and Cancel left those
  // edits behind while the list still showed the old one.
  ipcMain.handle('proposals:preview', (_, { bookPath, overrides }) => {
    const session = store.readSession()
    const result = computeOverride(session, bookPath, overrides)
    if (!result) return null
    return {
      proposedPath: result.rebuilt.proposedPath,
      confidence: result.rebuilt.confidence,
      changed: result.diff.changed,
      diff: result.diff,
    }
  })

  ipcMain.handle('proposals:rebuild', async (_, { bookPath, overrides }) => {
    const session = store.readSession()
    const result = computeOverride(session, bookPath, overrides)
    if (!result) return null
    const { merged, rebuilt, diff, proposedRelativePath } = result

    // A hand-edited match is an explicit instruction, so any difference it
    // produces counts as a fix — including a title-only rename the automatic
    // pass would have dismissed as cosmetic.
    const updatedBooks = session.books.map(b =>
      b.path === bookPath
        ? {
            ...b,
            metadata: merged,
            proposedPath: rebuilt.proposedPath,
            proposedRelativePath,
            diff,
            changed: diff.changed,
            structural: diff.structural,
            cosmetic: false,
            confidence: rebuilt.confidence,
            edited: true,
          }
        : b
    )
    store.writeSession({ ...session, books: updatedBooks })

    return updatedBooks.find(b => b.path === bookPath)
  })

  ipcMain.handle('proposals:execute', async (_, approved) => {
    // Commit anything enrichment is still holding, so preflight compares
    // against the proposals the user is actually looking at.
    flushSession()
    const session = store.readSession()
    const libraryPath = session?.libraryPath ?? null

    const checks = preflight(approved, session, libraryPath)
    const passing = approved.filter((_, i) => checks[i].ok)
    const batchId = libraryPath && passing.length > 0
      ? executor.planBatch(libraryPath, passing)
      : null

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

    // Update session in-place: moved books get their new path and cleared issues
    if (session?.books) {
      const resultsByFrom = new Map(results.map(r => [r.from, r]))
      const updatedBooks = session.books.map(book => {
        const result = resultsByFrom.get(book.path)
        if (!result || result.status !== 'moved') return book
        const newName = path.basename(result.to)
        const newRel = path.relative(libraryPath, result.to)
        return {
          ...book,
          path: result.to,
          folderName: newName,
          relativePath: newRel,
          segments: newRel.split(path.sep),
          asin: extractAsin(newName),
          issues: [],
          changed: false,
          structural: false,
          cosmetic: false,
          diff: null,
          proposedPath: null,
          proposedRelativePath: null,
        }
      })
      store.writeSession({ ...session, books: updatedBooks, approvedPaths: [] })
    }

    return { results, batchId }
  })

  // metadata-cache exposed stats() and clear() but nothing ever called them,
  // so a wrong cached record was stuck for its full 90-day life with no way
  // to force a refresh.
  // Export the pending plan so it can be checked outside the app. Reviewing
  // several hundred moves is easier in a spreadsheet than by scrolling, and a
  // record of what was about to happen is worth having before it happens.
  ipcMain.handle('plan:export', async (_, books) => {
    const session = store.readSession()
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
    fs.writeFileSync(result.filePath, `# snail-wrangler plan — ${session?.libraryPath ?? ''}\n${csv}`)
    return { saved: true, filePath: result.filePath, count: books.length }
  })

  ipcMain.handle('cache:stats', () => metadataCache.stats())
  ipcMain.handle('cache:clear', () => { metadataCache.clear(); return true })

  ipcMain.handle('session:get', () => store.readSession())
  ipcMain.handle('session:clear', () => { store.clearSession(); return true })
  ipcMain.handle('session:save-approved', (_, approvedPaths) => {
    store.updateApproved(approvedPaths)
    return true
  })

  // moves.log lives with the library, not with the scan session. Reading the
  // path from the session meant history went blank the moment the session was
  // cleared — including immediately after an undo, which used to clear it —
  // so a full log on disk reported "no moves have been performed yet".
  function historyLibraryPath() {
    return store.readSession()?.libraryPath ?? loadSettings().libraryPath ?? null
  }

  ipcMain.handle('history:list', () => history.listBatches(historyLibraryPath()))

  ipcMain.handle('history:plan-undo', (_, batchId) => history.planUndo(historyLibraryPath(), batchId))

  ipcMain.handle('history:undo', (_, batchId) => {
    const libraryPath = historyLibraryPath()
    if (!libraryPath) return []
    const results = history.executeUndo(libraryPath, batchId)

    // Walk the session back to match the disk rather than discarding it. A
    // rescan of a large library is expensive, and throwing one away as the
    // price of undo made undo something to avoid.
    const session = store.readSession()
    const reverted = new Map(
      results.filter(r => r.status === 'undone').map(r => [r.undoFrom, r.undoTo])
    )
    if (session?.books && reverted.size > 0) {
      const updatedBooks = session.books.map(book => {
        const original = reverted.get(book.path)
        if (!original) return book
        const relativePath = path.relative(session.libraryPath, original)
        return {
          ...book,
          path: original,
          folderName: path.basename(original),
          relativePath,
          segments: relativePath.split(path.sep),
          asin: extractAsin(path.basename(original)),
          // The book is back where it started, so whatever was wrong with
          // its location is wrong again. A rescan re-derives the detail.
          issues: [{ code: 'stale', label: 'Re-scan to re-check', severity: 'info' }],
          changed: false,
          cosmetic: false,
          diff: null,
          proposedPath: null,
          proposedRelativePath: null,
        }
      })
      store.writeSession({
        ...session,
        books: updatedBooks,
        approvedPaths: (session.approvedPaths ?? []).filter(p => !reverted.has(p)),
      })
    }

    return results
  })
}

module.exports = { registerHandlers }
