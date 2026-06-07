import React, { useState, useEffect } from 'react'

// A simple modal for overriding a book's metadata. The user can search
// Audnexus to pick a different match, or manually tweak the author,
// series, and series position fields. Save calls back to the main process
// to rebuild the proposal — sanitisation + path validation runs there.

export default function EditDrawer({ book, onClose, onApplied }) {
  const m = book.metadata ?? {}
  const [author, setAuthor] = useState(m.authors?.[0] ?? '')
  const [title, setTitle] = useState(m.title ?? '')
  const [seriesName, setSeriesName] = useState(m.seriesName ?? '')
  const [seriesPosition, setSeriesPosition] = useState(m.seriesPosition ?? '')
  const [asin, setAsin] = useState(m.asin ?? '')

  const [searchQuery, setSearchQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState(null)
  const [searchError, setSearchError] = useState(null)

  const [preview, setPreview] = useState(book.proposedPath ?? book.path)
  const [previewing, setPreviewing] = useState(false)
  const [saving, setSaving] = useState(false)

  // Rebuild preview whenever the user changes a field (debounced).
  useEffect(() => {
    const t = setTimeout(async () => {
      setPreviewing(true)
      const updated = await window.electron.rebuildProposal(book.path, {
        author, title, seriesName, seriesPosition, asin,
      })
      setPreviewing(false)
      if (updated?.proposedPath) setPreview(updated.proposedPath)
    }, 250)
    return () => clearTimeout(t)
  }, [author, title, seriesName, seriesPosition, asin])

  async function runSearch() {
    setSearching(true)
    setSearchError(null)
    const q = searchQuery.trim() || title
    const res = await window.electron.searchAudnexus(q, author || null)
    setSearching(false)
    setSearchError(res.error)
    setSearchResults(res.results)
  }

  function pickResult(r) {
    setTitle(r.title ?? '')
    setAuthor(r.authors?.[0] ?? '')
    setSeriesName(r.seriesName ?? '')
    setSeriesPosition(r.seriesPosition ?? '')
    setAsin(r.asin ?? '')
  }

  async function handleSave() {
    setSaving(true)
    const updated = await window.electron.rebuildProposal(book.path, {
      author, title, seriesName, seriesPosition, asin,
    })
    setSaving(false)
    onApplied?.(updated)
    onClose()
  }

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={e => e.stopPropagation()}>
        <div className="drawer-header">
          <h3>Edit match</h3>
          <button onClick={onClose}>Close</button>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Current folder</div>
          <code className="drawer-path">{book.path}</code>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Search Audnexus</div>
          <div className="drawer-row">
            <input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={`Search… (default: "${title}")`}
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
                <button key={i} className="search-result" onClick={() => pickResult(r)}>
                  <div className="search-result-title">{r.title}</div>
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
            <label>Author<input value={author} onChange={e => setAuthor(e.target.value)} /></label>
            <label>Title<input value={title} onChange={e => setTitle(e.target.value)} /></label>
            <label>Series<input value={seriesName} onChange={e => setSeriesName(e.target.value)} placeholder="(none)" /></label>
            <label>Series #<input value={seriesPosition} onChange={e => setSeriesPosition(e.target.value)} placeholder="(none)" /></label>
            <label>ASIN<input value={asin} onChange={e => setAsin(e.target.value)} placeholder="(none)" /></label>
          </div>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">New destination {previewing ? '…' : ''}</div>
          <code className="drawer-path to">{preview}</code>
        </div>

        <div className="drawer-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  )
}
