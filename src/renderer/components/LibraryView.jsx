import React, { useState, useMemo, useEffect, useRef } from 'react'
import BookCard from './BookCard'
import EditDrawer from './EditDrawer'
import useListNavigation from './useListNavigation'
import FilterBar from './FilterBar'
import { findDuplicates, duplicateInfoFor } from '../../shared/duplicates.mjs'

const FILTERS = [
  { id: 'issues', label: 'Needs attention',
    help: 'Everything with something wrong. The default working list.' },
  { id: 'all', label: 'All',
    help: 'Every book found, including the ones already filed correctly.' },
  { id: 'location', label: 'Wrong location',
    help: 'Would end up in a different author or series folder. The broadest placement filter.' },
  { id: 'missing_asin', label: 'Missing ASIN',
    help: 'No Audible ID in the folder name, though one was found for the book.' },
  { id: 'wrong_author', label: 'Wrong author',
    help: "The author folder doesn't match the book's first credited author." },
  { id: 'multi_author', label: 'Multi-author path',
    help: 'Folder names two or more authors. The target layout files under the first.' },
  { id: 'needs_number', label: 'Missing series #',
    help: 'Part of a series, but the folder carries no position number.' },
  { id: 'wrong_number', label: 'Wrong series #',
    help: 'The position in the folder name disagrees with the series.' },
  { id: 'root_level_series_book', label: 'Belongs in series',
    help: 'Sits directly under the author but belongs inside a series folder.' },
  { id: 'bad_structure', label: 'Bad structure',
    help: 'Old _ep# exports, books outside any author folder, names with no word breaks, and folders nested too deep.' },
  { id: 'duplicate', label: 'Duplicate',
    help: 'The same book found in more than one place. Pick which copy to keep.' },
  { id: 'no_match', label: 'No match found',
    help: 'Nothing on Audible matched confidently, so there is no proposal. Use Edit to search by hand.' },
  { id: 'title_differs', label: 'Title differs',
    help: "Correctly filed, but the folder title differs from Audible's. Never bulk-selected." },
  { id: 'number_style', label: 'Number style',
    help: 'Right position, different formatting — 1 versus 01, or [01] versus 01 -.' },
  { id: 'pending', label: 'Still looking up',
    help: 'Metadata lookup has not reached these yet.' },
]

const BAD_STRUCTURE = new Set(['ep_export', 'flat_books', 'anomaly', 'deep_nesting'])

// A fix is "safe" when the book was identified by an exact Audible ID
// round-trip or a near-certain title match. These are the ones worth offering
// as a one-click bulk selection; anything less certain deserves a look.
const SAFE_CONFIDENCE = 0.9

// Bulk selection covers structural fixes only. A title rename is a matter of
// taste even when the identification is certain, so it is always a deliberate
// per-book choice.
function isSafeFix(book) {
  return book.structural && !!book.proposedPath && (book.confidence ?? 0) >= SAFE_CONFIDENCE
}

function matchFilter(book, id) {
  if (id === 'all') return true
  if (id === 'issues') return book.issues?.length > 0
  // "Wrong location" is the question the other structural filters only answer
  // in pieces: whichever underlying issue caused it, would this book end up in
  // a different directory? The diff already knows.
  if (id === 'location') return !!(book.diff?.author || book.diff?.series)
  // Split apart because they are different decisions. Restyling "1 -" to
  // "01 -" is a convention choice across a whole series; changing a title is a
  // judgement about one book. Bundling them meant approving one to get the
  // other.
  if (id === 'title_differs') return !!book.cosmetic && !!book.diff?.title
  if (id === 'number_style') return !!book.cosmetic && !book.diff?.title && !!book.diff?.padding
  if (id === 'pending') return !!book.pending
  if (id === 'no_match') return !book.pending && !book.metadata
  if (id === 'bad_structure') return book.issues?.some(i => BAD_STRUCTURE.has(i.code))
  return book.issues?.some(i => i.code === id)
}

function searchText(book) {
  const m = book.metadata
  return [
    book.relativePath,
    book.folderName,
    m?.title,
    m?.seriesName,
    ...(m?.authors ?? []),
  ].filter(Boolean).join(' ').toLowerCase()
}

export default function LibraryView({
  books, approved, onApproveChange, onExecute, onRescan, onBack,
  onBookUpdated, scanning, skipped, scanInfo, enrichProgress, onStopEnriching, error,
}) {
  // Open on what needs attention. Landing on "All" buries the handful of
  // problems among thousands of correctly-filed books.
  const [activeFilter, setActiveFilter] = useState(
    () => (books.some(b => b.issues?.length > 0) ? 'issues' : 'all')
  )
  const [query, setQuery] = useState('')
  const [editingPath, setEditingPath] = useState(null)
  const [keepChoices, setKeepChoices] = useState(() => new Map())
  const [exported, setExported] = useState(null)
  const searchRef = useRef(null)
  const editingBook = books.find(b => b.path === editingPath) ?? null

  const counts = useMemo(() => {
    const c = Object.fromEntries(FILTERS.map(f => [f.id, 0]))
    c.all = books.length
    for (const b of books) {
      if (b.issues?.length > 0) c.issues++
      if (b.pending) c.pending++
      else if (!b.metadata) c.no_match++
      if (b.diff?.author || b.diff?.series) c.location++
      if (b.cosmetic && b.diff?.title) c.title_differs++
      if (b.cosmetic && !b.diff?.title && b.diff?.padding) c.number_style++
      let countedBadStructure = false
      for (const issue of (b.issues ?? [])) {
        if (BAD_STRUCTURE.has(issue.code)) {
          if (!countedBadStructure) { c.bad_structure++; countedBadStructure = true }
        } else if (c[issue.code] !== undefined) {
          c[issue.code]++
        }
      }
    }
    return c
  }, [books])

  const duplicateGroups = useMemo(() => findDuplicates(books), [books])

  // Only the copy the user is keeping may be acted on; the rest would race it
  // to the same destination.
  const suppressed = useMemo(() => {
    const out = new Set()
    for (const group of duplicateGroups.values()) {
      const keep = keepChoices.get(group.key) ?? group.suggested
      for (const b of group.books) if (b.path !== keep) out.add(b.path)
    }
    return out
  }, [duplicateGroups, keepChoices])

  function chooseKeeper(key, bookPath) {
    setKeepChoices(prev => {
      const next = new Map(prev)
      next.set(key, bookPath)
      return next
    })
    // Standing a copy down must also unselect it, or a stale approval sails
    // through into the batch.
    const group = duplicateGroups.get(key)
    if (group) {
      const nextApproved = new Set(approved)
      for (const b of group.books) if (b.path !== bookPath) nextApproved.delete(b.path)
      onApproveChange(nextApproved)
    }
  }

  const canFix = useMemo(
    () => book => book.changed && !!book.proposedPath && !suppressed.has(book.path),
    [suppressed]
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const byFilter = books.filter(b => matchFilter(b, activeFilter))
    if (!q) return byFilter
    return byFilter.filter(b => searchText(b).includes(q))
  }, [books, activeFilter, query])

  const visibleFixable = filtered.filter(canFix)
  const visibleSafe = filtered.filter(b => canFix(b) && isSafeFix(b))
  const unselectedSafe = visibleSafe.filter(b => !approved.has(b.path))

  function toggle(bookPath) {
    const next = new Set(approved)
    next.has(bookPath) ? next.delete(bookPath) : next.add(bookPath)
    onApproveChange(next)
  }

  const { cursor, setCursor, visibleCount, containerRef, sentinelRef, hasMore, grow } =
    useListNavigation({
      items: filtered,
      onApprove: book => { if (canFix(book)) toggle(book.path) },
      onEdit: book => { if (!book.pending) setEditingPath(book.path) },
      onSearchFocus: () => searchRef.current?.focus(),
    })

  function selectSafe() {
    const next = new Set(approved)
    visibleSafe.forEach(b => next.add(b.path))
    onApproveChange(next)
  }

  function approveVisible() {
    const next = new Set(approved)
    visibleFixable.forEach(b => next.add(b.path))
    onApproveChange(next)
  }

  async function exportPlan() {
    const selected = filtered.filter(b => approved.has(b.path) && canFix(b))
    const res = await window.electron.exportPlan(selected.length > 0 ? selected : visibleFixable)
    if (res?.saved) setExported(`Saved ${res.count} rows to ${res.filePath}`)
  }

  function skipVisible() {
    const next = new Set(approved)
    filtered.forEach(b => next.delete(b.path))
    onApproveChange(next)
  }

  const issueCount = counts.issues

  return (
    <div className="library-view">
      <div className="library-header">
        <div className="library-title-row">
          <button className="back-btn" onClick={onBack} title="Back to library config" aria-label="Back">←</button>
          <div>
            <div className="library-stats">{books.length.toLocaleString()} books</div>
            <div className="library-sub-stats">
              {issueCount > 0 ? `${issueCount} need attention · ` : 'Nothing needs attention · '}
              {approved.size} selected
              {skipped?.length > 0 && ` · ${skipped.length} folder${skipped.length !== 1 ? 's' : ''} skipped`}
            </div>
          </div>
        </div>
        <div className="library-actions">
          <input
            ref={searchRef}
            className="library-search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search title, author, path…  (/)"
            spellCheck={false}
            aria-label="Search books"
          />
          <button onClick={onRescan} disabled={scanning}>{scanning ? 'Scanning…' : 'Re-scan'}</button>
          <button onClick={selectSafe} disabled={unselectedSafe.length === 0}>
            Select safe fixes{unselectedSafe.length > 0 ? ` (${unselectedSafe.length})` : ''}
          </button>
          <button onClick={approveVisible} disabled={visibleFixable.length === 0}>Approve all visible</button>
          <button onClick={skipVisible}>Clear visible</button>
          <button onClick={exportPlan} disabled={visibleFixable.length === 0}>Export plan</button>
          <button className="primary" onClick={onExecute} disabled={approved.size === 0}>
            Fix {approved.size} item{approved.size !== 1 ? 's' : ''}
          </button>
        </div>
      </div>

      {/* Driven by scanInfo.enriching as well as the per-book stream: the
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

      {!enrichProgress && !scanInfo?.enriching && scanInfo?.cancelled && (
        <div className="notice notice-warning">
          Metadata lookup stopped early — <strong>{scanInfo.analysed}</strong> of{' '}
          <strong>{scanInfo.discovered}</strong> books were looked up. The rest have not been
          checked yet.
          <button className="link-btn" onClick={onRescan} disabled={scanning}>Finish the lookups</button>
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
        filters={FILTERS.filter(f => counts[f.id] > 0 || f.id === activeFilter || f.id === 'all')}
        counts={counts}
        active={activeFilter}
        onChange={setActiveFilter}
      />

      <div className="book-list" ref={containerRef}>
        {filtered.length === 0 && (
          <p className="list-empty">
            {query
              ? <>Nothing matches “{query}”. <button className="link-btn" onClick={() => setQuery('')}>Clear search</button></>
              : <>Nothing in this filter. <button className="link-btn" onClick={() => setActiveFilter('all')}>Show all books</button></>}
          </p>
        )}
        {filtered.slice(0, visibleCount).map((book, i) => (
          <BookCard
            key={book.path}
            book={book}
            index={i}
            focused={cursor === i}
            approved={approved.has(book.path)}
            fixable={canFix(book)}
            duplicate={duplicateInfoFor(book, duplicateGroups, keepChoices)}
            onChooseKeeper={chooseKeeper}
            onToggle={() => toggle(book.path)}
            onFocus={() => setCursor(i)}
            onEdit={() => setEditingPath(book.path)}
          />
        ))}
        {hasMore && (
          <div className="list-more" ref={sentinelRef}>
            <button className="link-btn" onClick={grow}>
              Showing {visibleCount} of {filtered.length} — show more
            </button>
          </div>
        )}
      </div>

      <div className="shortcut-hint">
        <kbd>j</kbd><kbd>k</kbd> move · <kbd>a</kbd> approve · <kbd>e</kbd> edit ·
        {' '}<kbd>/</kbd> search · <kbd>g</kbd>/<kbd>G</kbd> top/bottom
      </div>

      {editingBook && (
        <EditDrawer
          book={editingBook}
          onClose={() => setEditingPath(null)}
          onApplied={updated => onBookUpdated?.(updated)}
        />
      )}
    </div>
  )
}
