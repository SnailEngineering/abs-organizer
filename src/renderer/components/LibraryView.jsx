import React, { useState, useMemo } from 'react'
import BookCard from './BookCard'
import EditDrawer from './EditDrawer'

const FILTERS = [
  { id: 'all',          label: 'All' },
  { id: 'issues',       label: 'Has issues' },
  { id: 'missing_asin', label: 'Missing ASIN' },
  { id: 'wrong_author', label: 'Wrong author' },
  { id: 'multi_author', label: 'Multi-author path' },
  { id: 'needs_number', label: 'Missing series #' },
  { id: 'bad_structure',label: 'Bad structure' },
  { id: 'duplicate',    label: 'Duplicate' },
]

const BAD_STRUCTURE = new Set(['ep_export', 'flat_books', 'anomaly'])

// A fix is "safe" when the book was identified by an exact Audible ID
// round-trip or a near-certain title match. These are the ones worth
// offering as a one-click bulk selection; anything less certain should be
// looked at individually.
const SAFE_CONFIDENCE = 0.9

function isSafeFix(book) {
  return book.changed && !!book.proposedPath && (book.confidence ?? 0) >= SAFE_CONFIDENCE
}

function matchFilter(book, id) {
  if (id === 'all') return true
  if (id === 'issues') return book.issues?.length > 0
  if (id === 'bad_structure') return book.issues?.some(i => BAD_STRUCTURE.has(i.code))
  return book.issues?.some(i => i.code === id)
}

export default function LibraryView({ books, approved, onApproveChange, onExecute, onRescan, onBack, onBookUpdated, scanning }) {
  const [activeFilter, setActiveFilter] = useState('all')
  const [editingPath, setEditingPath] = useState(null)
  const editingBook = books.find(b => b.path === editingPath) ?? null

  const counts = useMemo(() => {
    const c = { all: books.length, issues: 0, missing_asin: 0, wrong_author: 0, multi_author: 0, needs_number: 0, bad_structure: 0, duplicate: 0 }
    for (const b of books) {
      if (b.issues?.length > 0) c.issues++
      for (const issue of (b.issues ?? [])) {
        if (BAD_STRUCTURE.has(issue.code)) c.bad_structure++
        else if (c[issue.code] !== undefined) c[issue.code]++
      }
    }
    return c
  }, [books])

  const filtered = useMemo(() => books.filter(b => matchFilter(b, activeFilter)), [books, activeFilter])

  const visibleFixable = filtered.filter(b => b.changed && !!b.proposedPath)
  const visibleSafe = filtered.filter(isSafeFix)
  const unselectedSafe = visibleSafe.filter(b => !approved.has(b.path))

  function toggle(bookPath) {
    const next = new Set(approved)
    next.has(bookPath) ? next.delete(bookPath) : next.add(bookPath)
    onApproveChange(next)
  }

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
          <button className="back-btn" onClick={onBack} title="Back to library config">←</button>
          <div>
            <div className="library-stats">{books.length.toLocaleString()} books</div>
            <div className="library-sub-stats">
              {issueCount > 0 ? `${issueCount} with issues · ` : 'No issues found · '}
              {approved.size} selected
            </div>
          </div>
        </div>
        <div className="library-actions">
          <button onClick={onRescan} disabled={scanning}>{scanning ? 'Scanning…' : 'Re-scan'}</button>
          <button onClick={selectSafe} disabled={unselectedSafe.length === 0}>
            Select safe fixes{unselectedSafe.length > 0 ? ` (${unselectedSafe.length})` : ''}
          </button>
          <button onClick={approveVisible} disabled={visibleFixable.length === 0}>Select all visible</button>
          <button onClick={skipVisible}>Clear visible</button>
          <button className="primary" onClick={onExecute} disabled={approved.size === 0}>
            Fix {approved.size} item{approved.size !== 1 ? 's' : ''}
          </button>
        </div>
      </div>

      <div className="filter-bar">
        {FILTERS.filter(f => f.id === 'all' || counts[f.id] > 0).map(f => (
          <button
            key={f.id}
            className={`filter-tab ${activeFilter === f.id ? 'active' : ''}`}
            onClick={() => setActiveFilter(f.id)}
          >
            {f.label}
            <span className="filter-count">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      <div className="book-list">
        {filtered.length === 0 && (
          <p className="list-empty">No books match this filter.</p>
        )}
        {filtered.map(book => (
          <BookCard
            key={book.path}
            book={book}
            approved={approved.has(book.path)}
            onToggle={() => toggle(book.path)}
            onEdit={() => setEditingPath(book.path)}
          />
        ))}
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
