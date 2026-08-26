import React, { useState, useEffect, useRef, useCallback } from 'react'

// Override a book's metadata by hand, or by picking a different match from
// Audible. Typing only ever previews — nothing is written until Apply — so
// Cancel genuinely discards. Sanitisation and path validation stay in the
// main process; this is just the form.

function initialFields(book) {
  const m = book.metadata ?? {}
  return {
    author: m.authors?.[0] ?? '',
    title: m.title ?? '',
    seriesName: m.seriesName ?? '',
    seriesPosition: m.seriesPosition ?? '',
    asin: m.asin ?? '',
  }
}

const POSITION_RE = /^\d+(\.\d+)?$/
// Mirrors isAsin() in src/main/asin.js — both B-prefixed and numeric
// (ISBN-style) Audible IDs are valid.
const ASIN_RE = /^(B[A-Z0-9]{9}|\d{9}[\dX])$/i

function validate(fields) {
  const errors = {}
  if (fields.seriesPosition && !POSITION_RE.test(fields.seriesPosition.trim())) {
    errors.seriesPosition = 'Must be a number, e.g. 1 or 2.5'
  }
  if (fields.seriesPosition && !fields.seriesName.trim()) {
    errors.seriesName = 'Needed for a numbered book'
  }
  if (fields.asin && !ASIN_RE.test(fields.asin.trim())) {
    errors.asin = 'Looks like B003P2WO5E or 1478948000'
  }
  if (!fields.title.trim()) {
    errors.title = 'Required'
  }
  return errors
}

export default function EditDrawer({ book, libraryId, scanId, onClose, onApplied }) {
  const [fields, setFields] = useState(() => initialFields(book))
  const [baseline] = useState(() => initialFields(book))

  const [searchQuery, setSearchQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState(null)
  const [searchError, setSearchError] = useState(null)

  const [preview, setPreview] = useState(book.proposedPath ?? book.path)
  const [previewing, setPreviewing] = useState(false)
  const [saving, setSaving] = useState(false)

  const drawerRef = useRef(null)

  const errors = validate(fields)
  const hasErrors = Object.keys(errors).length > 0
  const dirty = Object.keys(fields).some(k => fields[k] !== baseline[k])

  function set(key, value) {
    setFields(f => ({ ...f, [key]: value }))
  }

  const requestClose = useCallback(() => {
    if (dirty && !confirm('Discard your changes to this match?')) return
    onClose()
  }, [dirty, onClose])

  // Preview only. This never writes to the session, so abandoning the drawer
  // leaves the saved proposal exactly as it was.
  useEffect(() => {
    if (hasErrors) return
    let cancelled = false
    const t = setTimeout(async () => {
      setPreviewing(true)
      const result = await window.electron.previewProposal(scanId, book.path, fields)
      if (cancelled) return
      setPreviewing(false)
      if (result?.proposedPath) setPreview(result.proposedPath)
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [book.path, fields, hasErrors])

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); requestClose() }
    }
    const node = drawerRef.current
    node?.addEventListener('keydown', onKey)
    node?.querySelector('input')?.focus()
    return () => node?.removeEventListener('keydown', onKey)
  }, [requestClose])

  async function runSearch() {
    setSearching(true)
    setSearchError(null)
    const q = searchQuery.trim() || fields.title
    const res = await window.electron.searchMetadata(libraryId, q, fields.author || null)
    setSearching(false)
    setSearchError(res.error)
    setSearchResults(res.results)
  }

  function pickResult(r) {
    setFields({
      author: r.authors?.[0] ?? '',
      title: r.title ?? '',
      seriesName: r.seriesName ?? '',
      seriesPosition: r.seriesPosition ?? '',
      asin: r.asin ?? '',
    })
  }

  async function handleApply() {
    if (hasErrors) return
    setSaving(true)
    const updated = await window.electron.rebuildProposal(scanId, book.path, fields)
    setSaving(false)
    onApplied?.(updated)
    onClose()
  }

  return (
    <div className="drawer-backdrop" onClick={requestClose}>
      <div
        className="drawer"
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="Edit match"
        onClick={e => e.stopPropagation()}
      >
        <div className="drawer-header">
          <h3>Edit match</h3>
          <button onClick={requestClose}>Close</button>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Current folder</div>
          <code className="drawer-path">{book.path}</code>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Search Audible</div>
          <div className="drawer-row">
            <input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={`Search… (default: "${fields.title}")`}
              onKeyDown={e => e.key === 'Enter' && runSearch()}
            />
            <button onClick={runSearch} disabled={searching}>
              {searching ? 'Searching…' : 'Search'}
            </button>
          </div>
          {searchError && <p className="error-msg">Lookup failed: {searchError}</p>}
          {searchResults && searchResults.length === 0 && (
            <p className="drawer-empty">No results.</p>
          )}
          {searchResults && searchResults.length > 0 && (
            <div className="search-results">
              {searchResults.map((r, i) => (
                <button key={r.asin ?? i} className="search-result" onClick={() => pickResult(r)}>
                  <div className="search-result-title">
                    {r.title}
                    {typeof r.matchScore === 'number' && (
                      <span className="search-result-score">{Math.round(r.matchScore * 100)}%</span>
                    )}
                  </div>
                  <div className="search-result-sub">
                    {r.authors?.[0] ?? '—'}
                    {r.seriesName ? ` · ${r.seriesName}${r.seriesPosition ? ` #${r.seriesPosition}` : ''}` : ''}
                    {r.asin ? ` · ${r.asin}` : ''}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Overrides</div>
          <div className="drawer-grid">
            <Field label="Author"   value={fields.author}         onChange={v => set('author', v)} />
            <Field label="Title"    value={fields.title}          onChange={v => set('title', v)} error={errors.title} />
            <Field label="Series"   value={fields.seriesName}     onChange={v => set('seriesName', v)} placeholder="(none)" error={errors.seriesName} />
            <Field label="Series #" value={fields.seriesPosition} onChange={v => set('seriesPosition', v)} placeholder="(none)" error={errors.seriesPosition} />
            <Field label="ASIN"     value={fields.asin}           onChange={v => set('asin', v)} placeholder="(none)" error={errors.asin} />
          </div>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">New destination {previewing ? '…' : ''}</div>
          {hasErrors
            ? <p className="drawer-empty">Fix the fields above to see the destination.</p>
            : <code className="drawer-path to">{preview}</code>}
        </div>

        <div className="drawer-actions">
          <button onClick={requestClose}>Cancel</button>
          <button className="primary" onClick={handleApply} disabled={saving || hasErrors || !dirty}>
            {saving ? 'Saving…' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  )
}

function Field({ label, value, onChange, placeholder, error }) {
  return (
    <label className={error ? 'field-error' : undefined}>
      {label}
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} />
      {error && <span className="field-error-msg">{error}</span>}
    </label>
  )
}
