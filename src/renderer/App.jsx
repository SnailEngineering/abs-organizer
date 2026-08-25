import React, { useState, useEffect, useRef } from 'react'
import LibraryConfig from './components/LibraryConfig'
import ScanView from './components/ScanView'
import LibraryView from './components/LibraryView'
import SummaryView from './components/SummaryView'
import HistoryView from './components/HistoryView'
import ConfirmMoves from './components/ConfirmMoves'

export default function App() {
  const [view, setView] = useState('config')
  const [libraryPath, setLibraryPath] = useState('')
  const [region, setRegion] = useState('us')
  const [savedSession, setSavedSession] = useState(null)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState(null)
  const [enrichProgress, setEnrichProgress] = useState(null)
  const [executeProgress, setExecuteProgress] = useState(null)
  const [books, setBooks] = useState([])
  const [skipped, setSkipped] = useState([])
  const [scanInfo, setScanInfo] = useState(null)
  const [approved, setApproved] = useState(new Set())
  const [results, setResults] = useState([])
  const [lastBatchId, setLastBatchId] = useState(null)
  const [error, setError] = useState(null)
  const [confirming, setConfirming] = useState(null)

  const saveApprovedTimer = useRef(null)

  useEffect(() => {
    window.electron.getSettings().then(s => {
      if (s?.libraryPath) setLibraryPath(s.libraryPath)
      if (s?.region) setRegion(s.region)
    })
    window.electron.getSession().then(s => {
      if (s?.books?.length > 0) setSavedSession(s)
    })

    const unScan = window.electron.onScanProgress(setScanProgress)
    // Enriched books stream in one at a time behind the library view.
    const unBook = window.electron.onMetadataBook(({ book, done, total }) => {
      setBooks(prev => prev.map(b => (b.path === book.path ? book : b)))
      setEnrichProgress({ done, total })
    })
    const unDone = window.electron.onMetadataDone(stats => {
      setEnrichProgress(null)
      setScanInfo(prev => ({ ...(prev ?? {}), ...stats }))
    })
    const unExec = window.electron.onExecuteProgress(setExecuteProgress)
    return () => { unScan(); unBook(); unDone(); unExec() }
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
    setSkipped(session.skipped ?? [])
    setScanInfo(session.scan ?? null)
    // Nothing is selected on the user's behalf. Bulk selection is available
    // as an explicit action in the library view; see `Select safe fixes`.
    setApproved(new Set(session.approvedPaths ?? []))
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
    setEnrichProgress(null)
    setView('scanning')
    try {
      window.electron.saveSettings({ libraryPath: libPath, region })
      const { books: fetched, skipped: skippedFolders, scan } = await window.electron.scanLibrary(libPath)
      setBooks(fetched)
      setSkipped(skippedFolders ?? [])
      setScanInfo(scan ?? null)
      // Re-apply previously saved selections, but never select on the user's
      // behalf: moving folders is the user's decision to make explicitly.
      const session = await window.electron.getSession()
      const stillPresent = new Set(fetched.map(b => b.path))
      setApproved(new Set((session?.approvedPaths ?? []).filter(p => stillPresent.has(p))))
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

  // Ask before touching the filesystem. `handleExecute` only runs once the
  // user has seen the full list of moves and confirmed it.
  function requestExecute() {
    const toMove = books.filter(b => approved.has(b.path))
    if (toMove.length === 0) return
    setConfirming(toMove)
  }

  async function handleExecute() {
    const toMove = confirming ?? books.filter(b => approved.has(b.path))
    setConfirming(null)
    setExecuteProgress(null)
    setError(null)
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
          region={region}
          onRegionChange={next => {
            setRegion(next)
            window.electron.saveSettings({ libraryPath, region: next })
          }}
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
          onCancel={() => window.electron.cancelScan()}
        />
      )}
      {view === 'library' && (
        <LibraryView
          books={books}
          approved={approved}
          onApproveChange={setApproved}
          onExecute={requestExecute}
          onRescan={handleRescan}
          onBack={handleBack}
          onBookUpdated={updated => {
            if (!updated) return
            setBooks(prev => prev.map(b => b.path === updated.path ? { ...b, ...updated } : b))
          }}
          scanning={scanning}
          skipped={skipped}
          scanInfo={scanInfo}
          enrichProgress={enrichProgress}
          onStopEnriching={() => window.electron.cancelScan()}
          error={error}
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
        />
      )}
      {confirming && (
        <ConfirmMoves
          books={confirming}
          onCancel={() => setConfirming(null)}
          onConfirm={handleExecute}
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
