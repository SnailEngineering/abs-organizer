import React, { useState, useEffect } from 'react'
import ConfirmButton from './ConfirmButton'

// Audible's catalog is region-scoped, and Audnexus answers 404
// REGION_UNAVAILABLE for a book not sold in the region it is asked about —
// including titles that are perfectly ordinary elsewhere. Without a way to
// say which store a library came from, those books simply never resolve.
const REGIONS = [
  { id: 'us', label: 'United States' },
  { id: 'uk', label: 'United Kingdom' },
  { id: 'ca', label: 'Canada' },
  { id: 'au', label: 'Australia' },
  { id: 'de', label: 'Germany' },
  { id: 'fr', label: 'France' },
  { id: 'es', label: 'Spain' },
  { id: 'it', label: 'Italy' },
  { id: 'in', label: 'India' },
  { id: 'jp', label: 'Japan' },
  { id: 'br', label: 'Brazil' },
]

function formatDate(iso) {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

export default function LibraryConfig({
  libraryPath, region, savedSession, onScan, onResume,
  onDiscardSession, onHistory, onRegionChange, error,
}) {
  const [inputPath, setInputPath] = useState(libraryPath || '')
  const [cacheStats, setCacheStats] = useState(null)
  const [clearingCache, setClearingCache] = useState(false)

  useEffect(() => {
    if (libraryPath) setInputPath(libraryPath)
  }, [libraryPath])

  useEffect(() => { loadCacheStats() }, [])

  async function loadCacheStats() {
    setCacheStats(await window.electron.getCacheStats())
  }

  async function handleBrowse() {
    const selected = await window.electron.openFolderDialog()
    if (selected) setInputPath(selected)
  }

  function handleScan() {
    if (inputPath.trim()) onScan(inputPath.trim())
  }

  async function handleClearCache() {
    setClearingCache(true)
    await window.electron.clearCache()
    setClearingCache(false)
    await loadCacheStats()
  }

  const bookCount = savedSession?.books?.length ?? 0
  const issueCount = savedSession?.books?.filter(b => b.issues?.length > 0).length ?? 0
  const cachedTotal = cacheStats
    ? cacheStats.asinHits + cacheStats.asinMisses + cacheStats.searchHits + cacheStats.searchMisses
    : 0

  return (
    <div className="config-view">
      <h1>Snail Wrangler</h1>
      <p className="subtitle">Scan your audiobook library and fix its folder structure</p>

      <div className="path-row">
        <input
          value={inputPath}
          onChange={e => setInputPath(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleScan()}
          placeholder="/Volumes/CoyoteLake/Audiobooks"
          spellCheck={false}
          aria-label="Library path"
        />
        <button onClick={handleBrowse}>Browse</button>
      </div>

      <div className="config-row">
        <label className="config-field">
          Audible region
          <select value={region ?? 'us'} onChange={e => onRegionChange(e.target.value)}>
            {REGIONS.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>
        <p className="config-hint">
          Where your books were bought. Lookups for titles sold only in another
          store come back empty.
        </p>
      </div>

      {error && <p className="error-msg">{error}</p>}

      <button className="primary" onClick={handleScan} disabled={!inputPath.trim()}>
        Scan Library
      </button>

      {savedSession && bookCount > 0 && (
        <div className="resume-card">
          <div className="resume-info">
            <span className="resume-title">
              {bookCount.toLocaleString()} books · {issueCount} with issues
            </span>
            <span className="resume-meta">
              Last scanned {formatDate(savedSession.scannedAt)}
              {savedSession.scan?.cancelled && ' · stopped early'}
            </span>
            <span className="resume-path">{savedSession.libraryPath}</span>
          </div>
          <div className="resume-actions">
            <button className="primary" onClick={() => onResume(savedSession)}>Resume</button>
            <ConfirmButton onConfirm={onDiscardSession} confirmLabel="Confirm discard">
              Discard scan
            </ConfirmButton>
          </div>
        </div>
      )}

      <div className="config-footer">
        {onHistory && (
          <button className="link-btn" onClick={onHistory}>Move history</button>
        )}
        {cachedTotal > 0 && (
          <span className="config-footer-note">
            {cachedTotal.toLocaleString()} cached lookups
            {' · '}
            <ConfirmButton
              className="link-btn"
              onConfirm={handleClearCache}
              busy={clearingCache}
              busyLabel="Clearing…"
              confirmLabel="Confirm clear"
            >
              Clear metadata cache
            </ConfirmButton>
          </span>
        )}
      </div>
    </div>
  )
}
