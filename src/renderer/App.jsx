import React, { useState, useEffect } from 'react'
import useTheme from './useTheme'
import LibraryConfig from './components/LibraryConfig'
import ScanView from './components/ScanView'
import LibraryView from './components/LibraryView'
import SummaryView from './components/SummaryView'
import HistoryView from './components/HistoryView'
import ConfirmMoves from './components/ConfirmMoves'

// App owns which library is open and which of its scans is being reviewed.
// It deliberately does not own the books: those are read a page at a time by
// LibraryView, straight from the database.

export default function App() {
  // Stamps <html data-theme> from the saved setting, and follows the OS while
  // that setting is `system`.
  const [theme, setTheme] = useTheme()

  const [view, setView] = useState('config')
  const [library, setLibrary] = useState(null)
  const [scan, setScan] = useState(null)
  const [savedScan, setSavedScan] = useState(null)
  const [savedIssues, setSavedIssues] = useState(0)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState(null)
  const [enrichProgress, setEnrichProgress] = useState(null)
  const [executeProgress, setExecuteProgress] = useState(null)
  const [scanInfo, setScanInfo] = useState(null)
  const [results, setResults] = useState([])
  const [lastBatchId, setLastBatchId] = useState(null)
  const [error, setError] = useState(null)
  const [confirming, setConfirming] = useState(null)
  const [remainingIssues, setRemainingIssues] = useState(0)

  const libraryPath = library?.rootPath ?? ''
  const region = library?.options?.region ?? 'us'

  useEffect(() => {
    async function boot() {
      const active = await window.electron.getActiveLibrary()
      setLibrary(active)
      if (active) await loadSavedScan(active.id)
    }
    boot()

    const unScan = window.electron.onScanProgress(setScanProgress)
    const unBook = window.electron.onMetadataBook(({ done, total }) => setEnrichProgress({ done, total }))
    const unDone = window.electron.onMetadataDone(stats => {
      setEnrichProgress(null)
      setScanInfo(prev => ({ ...(prev ?? {}), ...stats }))
    })
    const unExec = window.electron.onExecuteProgress(setExecuteProgress)
    return () => { unScan(); unBook(); unDone(); unExec() }
  }, [])

  async function loadSavedScan(libraryId) {
    const current = await window.electron.getScan(libraryId)
    setSavedScan(current)
    setSavedIssues(current ? (await window.electron.getCounts(current.scanId)).issues ?? 0 : 0)
    return current
  }

  function openScan(current) {
    setScan(current)
    setScanInfo(current?.scan ?? null)
    setSavedScan(null)
    setView('library')
  }

  async function handleDiscardScan() {
    if (!library) return
    await window.electron.clearScan(library.id)
    setSavedScan(null)
    setSavedIssues(0)
  }

  async function runScan(rootPath) {
    setScanning(true)
    setError(null)
    setScanProgress(null)
    setEnrichProgress(null)
    setView('scanning')
    try {
      // Pointing at a new root makes it a library of its own; pointing at the
      // same one just makes it active again.
      const target = await window.electron.ensureLibrary({ rootPath, options: { region } })
      setLibrary(target)
      openScan(await window.electron.scanLibrary(target.id))
    } catch (err) {
      setError(err.message)
      setView(scan ? 'library' : 'config')
    } finally {
      setScanning(false)
    }
  }

  // Ask before touching the filesystem. `handleExecute` only runs once the
  // user has seen the full list of moves and confirmed it.
  async function requestExecute() {
    const toMove = await window.electron.getApproved(scan.scanId)
    if (toMove.length === 0) return
    setConfirming(toMove)
  }

  async function handleExecute() {
    const toMove = confirming ?? []
    setConfirming(null)
    setExecuteProgress(null)
    setError(null)
    setView('executing')
    try {
      const res = await window.electron.executeProposals(scan.scanId, toMove)
      setResults(res.results)
      setLastBatchId(res.batchId ?? null)
      setRemainingIssues((await window.electron.getCounts(scan.scanId)).issues ?? 0)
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

  async function handleBack() {
    if (library) await loadSavedScan(library.id)
    setView('config')
  }

  return (
    <div className="app">
      {view === 'config' && (
        <LibraryConfig
          libraryPath={libraryPath}
          region={region}
          onRegionChange={async next => {
            if (!library) { setLibrary({ ...library, options: { region: next } }); return }
            setLibrary(await window.electron.updateLibrary(library.id, { options: { region: next } }))
          }}
          savedScan={savedScan}
          savedIssues={savedIssues}
          onScan={runScan}
          onResume={openScan}
          onDiscardScan={handleDiscardScan}
          onHistory={() => setView('history')}
          error={error}
        />
      )}
      {view === 'history' && (
        <HistoryView libraryId={library?.id} onBack={() => setView('config')} />
      )}
      {view === 'scanning' && (
        <ScanView
          scanProgress={scanProgress}
          onCancel={() => window.electron.cancelScan(library?.id)}
        />
      )}
      {view === 'library' && scan && (
        <LibraryView
          libraryId={library?.id}
          scanId={scan.scanId}
          total={scan.total}
          skipped={scan.skipped}
          scanInfo={scanInfo}
          scanning={scanning}
          enrichProgress={enrichProgress}
          onExecute={requestExecute}
          onRescan={() => runScan(libraryPath)}
          onBack={handleBack}
          onStopEnriching={() => window.electron.cancelScan(library?.id)}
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
          libraryId={library?.id}
          remainingIssues={remainingIssues}
          onContinue={handleContinue}
          onBack={handleBack}
        />
      )}
    </div>
  )
}
