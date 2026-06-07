import React, { useState, useEffect, useRef } from 'react'
import LibraryConfig from './components/LibraryConfig'
import ScanView from './components/ScanView'
import LibraryView from './components/LibraryView'
import SummaryView from './components/SummaryView'
import HistoryView from './components/HistoryView'

export default function App() {
  const [view, setView] = useState('config')
  const [libraryPath, setLibraryPath] = useState('')
  const [savedSession, setSavedSession] = useState(null)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState(null)
  const [metadataProgress, setMetadataProgress] = useState(null)
  const [executeProgress, setExecuteProgress] = useState(null)
  const [books, setBooks] = useState([])
  const [approved, setApproved] = useState(new Set())
  const [results, setResults] = useState([])
  const [lastBatchId, setLastBatchId] = useState(null)
  const [error, setError] = useState(null)

  const saveApprovedTimer = useRef(null)

  useEffect(() => {
    window.electron.getSettings().then(s => {
      if (s?.libraryPath) setLibraryPath(s.libraryPath)
    })
    window.electron.getSession().then(s => {
      if (s?.books?.length > 0) setSavedSession(s)
    })

    const unScan = window.electron.onScanProgress(setScanProgress)
    const unMeta = window.electron.onMetadataProgress(setMetadataProgress)
    const unExec = window.electron.onExecuteProgress(setExecuteProgress)
    return () => { unScan(); unMeta(); unExec() }
  }, [])

  // Debounce-persist approved selections into the session
  useEffect(() => {
    if (view !== 'library') return
    clearTimeout(saveApprovedTimer.current)
    saveApprovedTimer.current = setTimeout(() => {
      window.electron.saveApproved([...approved])
    }, 800)
    return () => clearTimeout(saveApprovedTimer.current)
  }, [approved, view])

  function handleResume(session) {
    setLibraryPath(session.libraryPath)
    setBooks(session.books ?? [])
    const savedApproved = new Set(session.approvedPaths ?? [])
    if (savedApproved.size > 0) {
      setApproved(savedApproved)
    } else {
      // Default to approving high-confidence fixable items
      setApproved(new Set(
        (session.books ?? []).filter(b => b.changed && (b.confidence ?? 0) >= 0.8).map(b => b.path)
      ))
    }
    setSavedSession(null)
    setView('library')
  }

  function handleDiscardSession() {
    window.electron.clearSession()
    setSavedSession(null)
  }

  async function runScan(libPath) {
    setScanning(true)
    setError(null)
    setScanProgress(null)
    setMetadataProgress(null)
    setView('scanning')
    try {
      window.electron.saveSettings({ libraryPath: libPath })
      const { books: fetched } = await window.electron.scanLibrary(libPath)
      setBooks(fetched)
      // Re-apply any previously saved approved selections that still exist
      const session = await window.electron.getSession()
      const savedApproved = new Set(session?.approvedPaths ?? [])
      setApproved(savedApproved.size > 0 ? savedApproved :
        new Set(fetched.filter(b => b.changed && (b.confidence ?? 0) >= 0.8).map(b => b.path))
      )
      setView('library')
    } catch (err) {
      setError(err.message)
      setView(books.length > 0 ? 'library' : 'config')
    } finally {
      setScanning(false)
    }
  }

  async function handleScan(libPath) {
    setLibraryPath(libPath)
    setSavedSession(null)
    await runScan(libPath)
  }

  async function handleRescan() {
    await runScan(libraryPath)
  }

  async function handleExecute() {
    const toMove = books.filter(b => approved.has(b.path))
    setExecuteProgress(null)
    setView('executing')
    try {
      const res = await window.electron.executeProposals(toMove)
      setResults(res.results)
      setLastBatchId(res.batchId ?? null)
      // Load updated books from session (moved ones now have updated paths + no issues)
      const session = await window.electron.getSession()
      if (session?.books) {
        setBooks(session.books)
      }
      setApproved(new Set())
      setView('summary')
    } catch (err) {
      setError(err.message)
      setView('library')
    }
  }

  function handleContinue() {
    setResults([])
    setView('library')
  }

  function handleBack() {
    window.electron.getSession().then(s => setSavedSession(s ?? null))
    setView('config')
  }

  const remainingIssues = books.filter(b => b.issues?.length > 0).length

  return (
    <div className="app">
      {view === 'config' && (
        <LibraryConfig
          libraryPath={libraryPath}
          savedSession={savedSession}
          onScan={handleScan}
          onResume={handleResume}
          onDiscardSession={handleDiscardSession}
          onHistory={() => setView('history')}
          error={error}
        />
      )}
      {view === 'history' && (
        <HistoryView onBack={() => setView('config')} />
      )}
      {view === 'scanning' && (
        <ScanView
          scanProgress={scanProgress}
          metadataProgress={metadataProgress}
          onCancel={() => window.electron.cancelScan()}
        />
      )}
      {view === 'library' && (
        <LibraryView
          books={books}
          approved={approved}
          onApproveChange={setApproved}
          onExecute={handleExecute}
          onRescan={handleRescan}
          onBack={handleBack}
          onBookUpdated={updated => {
            if (!updated) return
            setBooks(prev => prev.map(b => b.path === updated.path ? { ...b, ...updated } : b))
          }}
          scanning={scanning}
        />
      )}
      {view === 'executing' && (
        <ScanView
          scanProgress={{
            phase: 'executing',
            message: executeProgress
              ? `Moving ${executeProgress.current} of ${executeProgress.total}…`
              : 'Moving folders…',
            progress: executeProgress
              ? executeProgress.current / executeProgress.total
              : 0,
          }}
          metadataProgress={null}
        />
      )}
      {view === 'summary' && (
        <SummaryView
          results={results}
          batchId={lastBatchId}
          remainingIssues={remainingIssues}
          onContinue={handleContinue}
          onBack={handleBack}
        />
      )}
    </div>
  )
}
