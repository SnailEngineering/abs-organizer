import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import ItemCard from './ItemCard'
import EditDrawer from './EditDrawer'
import RescanDialog from './RescanDialog'
import useListNavigation from './useListNavigation'
import FilterBar from './FilterBar'
import { duplicateInfoFor } from '../../shared/duplicates.mjs'

// The review list.
//
// Nothing here holds the library any more. The filters, their counts, the
// duplicate groups and the selection all live in SQL; this asks for a page at
// a time and for the counts that label the tabs. Bulk actions are sent as
// "everything matching this filter" rather than as a list of items, so
// approving eight hundred fixes is one statement instead of eight hundred
// records making a round trip.

const PAGE_SIZE = 60
const REFRESH_DEBOUNCE_MS = 400

export default function LibraryView({
  libraryId, scanId, total, skipped, scanInfo, scanning, error,
  enrichProgress, onRescan, onBack, onExecute, onStopEnriching,
  onScanFolder, partial, onDismissPartial,
}) {
  const [filters, setFilters] = useState([])
  // The media type's roles and diff wording, so the cards can say what a move
  // fixes without knowing what an audiobook is.
  const [type, setType] = useState(null)
  const [counts, setCounts] = useState({})
  const [activeFilter, setActiveFilter] = useState(null)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [window_, setWindow] = useState({ offset: 0, items: [], total: 0 })
  const [actions, setActions] = useState({ fixable: 0, safe: 0, unselectedSafe: 0, approved: 0 })
  const [groups, setGroups] = useState(new Map())
  const [keepChoices, setKeepChoices] = useState(() => new Map())
  const [editingPath, setEditingPath] = useState(null)
  const [exported, setExported] = useState(null)
  const [rescanning, setRescanning] = useState(false)
  // A folder being dragged over the window. Counted rather than flagged:
  // dragenter and dragleave fire for every child the pointer crosses, and a
  // flag would flicker the overlay off at each one.
  // What the walk left out — loose films, unplaceable episodes, unreadable or
  // over-deep folders. Counted in the header; listed on request.
  const [showSkipped, setShowSkipped] = useState(false)
  const [dragDepth, setDragDepth] = useState(0)
  const [dropError, setDropError] = useState(null)
  const searchRef = useRef(null)
  const refreshTimer = useRef(null)
  const loadingMore = useRef(false)
  // The window as it stands right now, for the callbacks that extend it —
  // reading it from state would close over whichever value they were built
  // with, and appending to a stale window loses pages.
  const windowRef = useRef(window_)
  useEffect(() => { windowRef.current = window_ }, [window_])

  // Only the copy the user is keeping may be acted on; the rest would race it
  // to the same destination.
  const suppressed = useMemo(() => {
    const out = new Set()
    for (const group of groups.values()) {
      const keep = keepChoices.get(group.key) ?? group.suggested
      for (const b of group.items) if (b.path !== keep) out.add(b.path)
    }
    return out
  }, [groups, keepChoices])

  const excluded = useMemo(() => [...suppressed], [suppressed])

  const loadDuplicates = useCallback(async () => {
    const list = await window.electron.getDuplicates(scanId)
    setGroups(new Map(list.map(g => [g.key, g])))
  }, [scanId])

  const loadCounts = useCallback(async () => {
    setCounts(await window.electron.getCounts(scanId))
  }, [scanId])

  const loadActions = useCallback(async (filter, q, exclude) => {
    setActions(await window.electron.getActionCounts(scanId, { filter, query: q, exclude }))
  }, [scanId])

  const loadPage = useCallback(async (filter, q, offset) => {
    const page = await window.electron.getPage(scanId, { filter, query: q, limit: PAGE_SIZE, offset })
    setWindow({ offset: page.offset, items: page.items, total: page.total })
  }, [scanId])

  // Filters and the opening view. Landing on "All" buries the handful of
  // problems among thousands of correctly-filed items, so open on what needs
  // attention when there is anything.
  useEffect(() => {
    let cancelled = false
    async function boot() {
      const [list, c, mediaType] = await Promise.all([
        window.electron.getFilters(libraryId),
        window.electron.getCounts(scanId),
        window.electron.getMediaType(libraryId),
      ])
      if (cancelled) return
      setFilters(list)
      setType(mediaType)
      setCounts(c)
      setActiveFilter(prev => prev ?? (c.issues > 0 ? 'issues' : 'all'))
      loadDuplicates()
    }
    boot()
    return () => { cancelled = true }
  }, [scanId, libraryId, loadDuplicates])

  // Typing shouldn't fire a query per keystroke.
  useEffect(() => {
    const id = setTimeout(() => setSearch(query.trim()), 200)
    return () => clearTimeout(id)
  }, [query])

  // A new filter or search is a new list: back to the first page.
  useEffect(() => {
    if (!activeFilter) return
    loadPage(activeFilter, search, 0)
  }, [activeFilter, search, scanId, loadPage])

  // The bulk-action counts also move when a duplicate is stood down, which
  // does not change the list itself.
  useEffect(() => {
    if (!activeFilter) return
    loadActions(activeFilter, search, excluded)
  }, [activeFilter, search, excluded, loadActions])

  // Enrichment streams results in behind the list. Patch the card if it is on
  // screen, and refresh the counts on a debounce — they move constantly during
  // a first scan and re-querying per item would be pointless.
  useEffect(() => {
    const offItem = window.electron.onMetadataItem(({ scanId: id, item }) => {
      if (id !== scanId) return
      setWindow(w => {
        const at = w.items.findIndex(b => b.path === item.path)
        if (at < 0) return w
        const items = [...w.items]
        items[at] = { ...items[at], ...item }
        return { ...w, items }
      })
      clearTimeout(refreshTimer.current)
      refreshTimer.current = setTimeout(() => {
        loadCounts()
        loadActions(activeFilter, search, excluded)
      }, REFRESH_DEBOUNCE_MS)
    })
    const offDone = window.electron.onMetadataDone(({ scanId: id }) => {
      if (id !== scanId) return
      clearTimeout(refreshTimer.current)
      loadCounts()
      loadDuplicates()
      if (activeFilter) {
        loadPage(activeFilter, search, 0)
        loadActions(activeFilter, search, excluded)
      }
    })
    return () => {
      offItem()
      offDone()
      clearTimeout(refreshTimer.current)
    }
  }, [scanId, activeFilter, search, excluded, loadCounts, loadActions, loadPage, loadDuplicates])

  const canFix = useCallback(
    item => item.changed && !!item.proposedPath && !suppressed.has(item.path),
    [suppressed]
  )

  // Re-read the window that is currently on screen, keeping its size and
  // position, rather than snapping the user back to the first page.
  const reloadWindow = useCallback(async () => {
    const w = windowRef.current
    const page = await window.electron.getPage(scanId, {
      filter: activeFilter, query: search,
      limit: Math.max(w.items.length, PAGE_SIZE), offset: w.offset,
    })
    setWindow({ offset: page.offset, items: page.items, total: page.total })
  }, [scanId, activeFilter, search])

  async function refresh({ page = true } = {}) {
    await Promise.all([
      loadCounts(),
      loadActions(activeFilter, search, excluded),
      page ? reloadWindow() : Promise.resolve(),
    ])
  }

  async function toggle(item) {
    const next = !item.approved
    // Optimistic: the card responds now, the count catches up.
    setWindow(w => ({
      ...w,
      items: w.items.map(b => (b.path === item.path ? { ...b, approved: next } : b)),
    }))
    await window.electron.approveItem(scanId, item.path, next)
    loadActions(activeFilter, search, excluded)
  }

  async function bulk(mode) {
    await window.electron.approveMatching(scanId, { filter: activeFilter, query: search, exclude: excluded, mode })
    await refresh()
  }

  async function chooseKeeper(key, itemPath) {
    setKeepChoices(prev => new Map(prev).set(key, itemPath))
    // Standing a copy down must also unselect it, or a stale approval sails
    // through into the batch.
    const group = groups.get(key)
    if (!group) return
    await Promise.all(
      group.items
        .filter(b => b.path !== itemPath)
        .map(b => window.electron.approveItem(scanId, b.path, false))
    )
    await refresh()
  }

  async function exportPlan() {
    const res = await window.electron.exportPlan(scanId, {
      filter: activeFilter, query: search, exclude: excluded,
    })
    if (res?.saved) setExported(`Saved ${res.count} rows to ${res.filePath}`)
  }

  const loadMore = useCallback(async () => {
    const w = windowRef.current
    if (loadingMore.current || w.offset + w.items.length >= w.total) return
    loadingMore.current = true
    try {
      const page = await window.electron.getPage(scanId, {
        filter: activeFilter, query: search,
        limit: PAGE_SIZE, offset: w.offset + w.items.length,
      })
      setWindow(prev => (
        // Only append if the window is still the one that asked.
        prev.offset === w.offset && prev.items.length === w.items.length
          ? { ...prev, items: [...prev.items, ...page.items], total: page.total }
          : prev
      ))
    } finally {
      loadingMore.current = false
    }
  }, [scanId, activeFilter, search])

  const jumpToStart = useCallback(() => loadPage(activeFilter, search, 0), [loadPage, activeFilter, search])
  const jumpToEnd = useCallback(
    () => loadPage(activeFilter, search, Math.max(0, window_.total - PAGE_SIZE)),
    [loadPage, activeFilter, search, window_.total]
  )

  const { cursor, setCursor, containerRef, sentinelRef, hasMore, loaded } = useListNavigation({
    items: window_.items,
    total: window_.total,
    offset: window_.offset,
    onLoadMore: loadMore,
    onJumpToStart: jumpToStart,
    onJumpToEnd: jumpToEnd,
    onApprove: item => { if (canFix(item)) toggle(item) },
    onEdit: item => { if (!item.pending) setEditingPath(item.path) },
    onSearchFocus: () => searchRef.current?.focus(),
    resetKey: `${activeFilter}|${search}|${scanId}`,
  })

  const editingItem = window_.items.find(b => b.path === editingPath) ?? null
  const issueCount = counts.issues ?? 0
  const visible = filters.filter(f => (counts[f.id] ?? 0) > 0 || f.id === activeFilter || f.id === 'all')

  const unit = (type?.unit ?? 'items').toLowerCase()
  const one = unit.replace(/s$/, '')
  const carriesFiles = e => Array.from(e.dataTransfer?.types ?? []).includes('Files')

  // A folder dropped from Finder or Explorer re-scans the part of the library
  // it is in, and keeps everything else from the scan already here.
  const dropHandlers = {
    onDragEnter: e => {
      if (!carriesFiles(e) || scanning) return
      e.preventDefault()
      setDragDepth(d => d + 1)
    },
    onDragOver: e => {
      if (!carriesFiles(e) || scanning) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: e => {
      if (!carriesFiles(e)) return
      setDragDepth(d => Math.max(0, d - 1))
    },
    onDrop: e => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      setDragDepth(0)
      if (scanning) return
      const files = Array.from(e.dataTransfer.files)
      if (files.length !== 1) {
        setDropError('Drop one folder at a time.')
        return
      }
      const dropped = window.electron.pathForFile(files[0])
      if (!dropped) {
        setDropError('That is not a folder on this computer.')
        return
      }
      setDropError(null)
      onScanFolder?.(dropped)
    },
  }

  return (
    <div className={`library-view${dragDepth > 0 ? ' drop-armed' : ''}`} {...dropHandlers}>
      {dragDepth > 0 && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-card">
            <strong>Drop to scan just this folder</strong>
            <span>
              Its top-level folder is walked again and anything new in it is looked up. The rest of
              the library is kept as it is.
            </span>
          </div>
        </div>
      )}
      <div className="library-header">
        <div className="library-title-row">
          <button className="back-btn" onClick={onBack} title="Back to all libraries" aria-label="Back to all libraries">←</button>
          <div>
            <div className="library-stats">{(total ?? 0).toLocaleString()} {(type?.unit ?? 'items').toLowerCase()}</div>
            <div className="library-sub-stats">
              {issueCount > 0 ? `${issueCount} need attention · ` : 'Nothing needs attention · '}
              {actions.approved} selected
              {skipped?.length > 0 && <>
                {' · '}
                <button className="link-btn" onClick={() => setShowSkipped(s => !s)} aria-expanded={showSkipped}>
                  {skipped.length.toLocaleString()} skipped
                </button>
              </>}
            </div>
          </div>
        </div>
        <div className="library-actions">
          <input
            ref={searchRef}
            className="library-search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={`Search ${type?.searchHint ?? 'title'}, path…  (/)`}
            spellCheck={false}
            aria-label="Search library"
          />
          <button onClick={() => setRescanning(true)} disabled={scanning}>
            {scanning ? 'Scanning…' : 'Re-scan'}
          </button>
          <button onClick={() => bulk('safe')} disabled={actions.unselectedSafe === 0}>
            Select safe fixes{actions.unselectedSafe > 0 ? ` (${actions.unselectedSafe})` : ''}
          </button>
          <button onClick={() => bulk('fixable')} disabled={actions.fixable === 0}>Approve all visible</button>
          <button onClick={() => bulk('clear')}>Clear visible</button>
          <button onClick={exportPlan} disabled={actions.fixable === 0}>Export plan</button>
          <button className="primary" onClick={onExecute} disabled={actions.approved === 0}>
            Fix {actions.approved} item{actions.approved !== 1 ? 's' : ''}
          </button>
        </div>
      </div>

      {/* Driven by scanInfo.enriching as well as the per-item stream: the
          first lookup takes a second to land, and a library full of pending
          cards with no explanation above them is worse than a bar at zero. */}
      {(enrichProgress || scanInfo?.enriching) && (
        <div className="notice notice-progress">
          <span
            className="notice-bar"
            style={{ '--pct': `${Math.round(((enrichProgress?.done ?? 0) / Math.max(enrichProgress?.total ?? scanInfo?.discovered ?? 1, 1)) * 100)}%` }}
          />
          Looking up metadata — <strong>{enrichProgress?.done ?? 0}</strong> of{' '}
          <strong>{enrichProgress?.total ?? scanInfo?.discovered ?? 0}</strong>. You can review
          and fix what has already resolved while this finishes.
          <button className="link-btn" onClick={onStopEnriching}>Stop looking up</button>
        </div>
      )}

      {showSkipped && skipped?.length > 0 && (
        <div className="notice notice-info skipped-list">
          <div className="skipped-head">
            <span>
              Left out of this scan: <strong>{skipped.length.toLocaleString()}</strong>{' '}
              {skipped.length === 1 ? 'folder or file' : 'folders and files'}. Nothing here will be moved.
            </span>
            <button className="link-btn" onClick={() => setShowSkipped(false)}>Hide</button>
          </div>
          <ul>
            {skipped.map(s => (
              <li key={s.relativePath}>
                <code>{s.relativePath}</code> <span className="skipped-reason">{s.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!enrichProgress && !scanInfo?.enriching && scanInfo?.cancelled && (
        <div className="notice notice-warning">
          Metadata lookup stopped early — <strong>{scanInfo.analysed}</strong> of{' '}
          <strong>{scanInfo.discovered}</strong> {(type?.unit ?? 'items').toLowerCase()} were looked up. The rest have not been
          checked yet.
          <button className="link-btn" onClick={() => onRescan('soft')} disabled={scanning}>Finish the lookups</button>
        </div>
      )}

      {partial && (
        <div className="notice notice-info">
          Scanned <strong>{partial.folder}</strong> — {partial.found.toLocaleString()} {partial.found === 1 ? one : unit}
          {partial.added > 0 ? <>, <strong>{partial.added}</strong> new</> : ', nothing new'}.
          <button className="link-btn" onClick={onDismissPartial}>Dismiss</button>
        </div>
      )}

      {dropError && (
        <div className="notice notice-warning">
          {dropError}
          <button className="link-btn" onClick={() => setDropError(null)}>Dismiss</button>
        </div>
      )}

      {exported && (
        <div className="notice notice-info">
          {exported}
          <button className="link-btn" onClick={() => setExported(null)}>Dismiss</button>
        </div>
      )}

      {error && <p className="error-msg library-error">{error}</p>}

      <FilterBar
        filters={visible}
        counts={counts}
        active={activeFilter}
        onChange={setActiveFilter}
      />

      <div className="item-list" ref={containerRef}>
        {window_.total === 0 && (
          <p className="list-empty">
            {search
              ? <>Nothing matches “{search}”. <button className="link-btn" onClick={() => setQuery('')}>Clear search</button></>
              : <>Nothing in this filter. <button className="link-btn" onClick={() => setActiveFilter('all')}>Show all</button></>}
          </p>
        )}
        {window_.items.map((item, i) => (
          <ItemCard
            key={item.path}
            item={item}
            type={type}
            index={i}
            focused={cursor === i}
            approved={!!item.approved}
            fixable={canFix(item)}
            duplicate={duplicateInfoFor(item, groups, keepChoices, type)}
            onChooseKeeper={chooseKeeper}
            onToggle={() => toggle(item)}
            onFocus={() => setCursor(i)}
            onEdit={() => setEditingPath(item.path)}
          />
        ))}
        {hasMore && (
          <div className="list-more" ref={sentinelRef}>
            <button className="link-btn" onClick={loadMore}>
              Showing {loaded} of {window_.total} — show more
            </button>
          </div>
        )}
      </div>

      <div className="shortcut-hint">
        <kbd>j</kbd><kbd>k</kbd> move · <kbd>a</kbd> approve · <kbd>e</kbd> edit ·
        {' '}<kbd>/</kbd> search · <kbd>g</kbd>/<kbd>G</kbd> top/bottom · drop a folder to scan just that part
      </div>

      {rescanning && (
        <RescanDialog
          libraryId={libraryId}
          type={type}
          onCancel={() => setRescanning(false)}
          onConfirm={mode => { setRescanning(false); onRescan(mode) }}
        />
      )}

      {editingItem && (
        <EditDrawer
          item={editingItem}
          type={type}
          libraryId={libraryId}
          scanId={scanId}
          onClose={() => setEditingPath(null)}
          onApplied={updated => {
            if (!updated) return
            setWindow(w => ({
              ...w,
              items: w.items.map(b => (b.path === updated.path ? { ...b, ...updated } : b)),
            }))
            refresh({ page: false })
          }}
        />
      )}
    </div>
  )
}
