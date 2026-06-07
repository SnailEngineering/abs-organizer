import React, { useState, useEffect } from 'react'

function formatDate(iso) {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

export default function LibraryConfig({ libraryPath, savedSession, onScan, onResume, onDiscardSession, onHistory, error }) {
  const [inputPath, setInputPath] = useState(libraryPath || '')

  useEffect(() => {
    if (libraryPath) setInputPath(libraryPath)
  }, [libraryPath])

  async function handleBrowse() {
    const selected = await window.electron.openFolderDialog()
    if (selected) setInputPath(selected)
  }

  function handleScan() {
    if (inputPath.trim()) onScan(inputPath.trim())
  }

  const bookCount = savedSession?.books?.length ?? 0
  const issueCount = savedSession?.books?.filter(b => b.issues?.length > 0).length ?? 0

  return (
    <div className="config-view">
      <h1>ABS Organizer</h1>
      <p className="subtitle">Scan your AudioBookshelf library and fix folder structure</p>

      <div className="path-row">
        <input
          value={inputPath}
          onChange={e => setInputPath(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleScan()}
          placeholder="/Volumes/CoyoteLake/Audiobooks"
          spellCheck={false}
        />
        <button onClick={handleBrowse}>Browse</button>
      </div>

      {error && <p className="error-msg">{error}</p>}

      <button className="primary" onClick={handleScan} disabled={!inputPath.trim()}>
        Scan Library
      </button>

      {onHistory && (
        <button className="link-btn" onClick={onHistory}>Move history</button>
      )}

      {savedSession && bookCount > 0 && (
        <div className="resume-card">
          <div className="resume-info">
            <span className="resume-title">
              {bookCount.toLocaleString()} books · {issueCount} with issues
            </span>
            <span className="resume-meta">Last scanned {formatDate(savedSession.scannedAt)}</span>
            <span className="resume-path">{savedSession.libraryPath}</span>
          </div>
          <div className="resume-actions">
            <button className="primary" onClick={() => onResume(savedSession)}>Resume</button>
            <button onClick={onDiscardSession}>Clear all</button>
          </div>
        </div>
      )}
    </div>
  )
}
