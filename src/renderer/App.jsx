import React, { useState, useEffect, useCallback } from 'react'
import useTheme from './useTheme'
import HomeView from './components/HomeView'
import AddLibrary from './components/AddLibrary'
import LibrarySettings from './components/LibrarySettings'
import ScanView from './components/ScanView'
import LibraryView from './components/LibraryView'
import SummaryView from './components/SummaryView'
import HistoryView from './components/HistoryView'
import ConfirmMoves from './components/ConfirmMoves'

// App owns which library is open and which of its scans is being reviewed.
// It deliberately does not own the items: those are read a page at a time by
// LibraryView, straight from the database.
//
// The app opens on the home screen now rather than on one hardcoded path, so
// "which library" is a real question — `activeId` answers it, and `cards`
// holds what the home screen shows about each of them.

export default function App() {
  // Stamps <html data-theme> from the saved setting, and follows the OS while
  // that setting is `system`.
  const [theme, setTheme] = useTheme()

  const [view, setView] = useState('home')
  const [cards, setCards] = useState([])
  const [types, setTypes] = useState([])
  const [activeId, setActiveId] = useState(null)
  const [adding, setAdding] = useState(false)

  const [scan, setScan] = useState(null)
  const [scanningId, setScanningId] = useState(null)
  const [scanProgress, setScanProgress] = useState(null)
  const [enrichProgress, setEnrichProgress] = useState(null)
  const [executeProgress, setExecuteProgress] = useState(null)
  const [scanInfo, setScanInfo] = useState(null)
  const [results, setResults] = useState([])
  const [lastBatchId, setLastBatchId] = useState(null)
  const [error, setError] = useState(null)
  const [confirming, setConfirming] = useState(null)
  const [remainingIssues, setRemainingIssues] = useState(0)
  // What the last partial scan found, for the notice above the list.
  const [partial, setPartial] = useState(null)

  const active = cards.find(card => card.id === activeId) ?? null
  const activeType = active?.type ?? null

  const refreshCards = useCallback(async () => {
    const next = await window.electron.getLibraryCards()
    setCards(next)
    return next
  }, [])

  useEffect(() => {
    async function boot() {
      setTypes(await window.electron.getMediaTypes())
      const next = await refreshCards()
      const current = await window.electron.getActiveLibrary()
      setActiveId(current?.id ?? next[0]?.id ?? null)
    }
    boot()

    const unScan = window.electron.onScanProgress(setScanProgress)
    const unItem = window.electron.onMetadataItem(({ done, total }) => setEnrichProgress({ done, total }))
    const unDone = window.electron.onMetadataDone(stats => {
      setEnrichProgress(null)
      setScanInfo(prev => ({ ...(prev ?? {}), ...stats }))
    })
    const unExec = window.electron.onExecuteProgress(setExecuteProgress)
    return () => { unScan(); unItem(); unDone(); unExec() }
  }, [refreshCards])

  function openScan(current) {
    setPartial(current?.partial ?? null)
    setScan(current)
    setScanInfo(current?.scan ?? null)
    setView('library')
  }

  async function goHome() {
    await refreshCards()
    setView('home')
  }

  // "Open library" on a card that has been scanned resumes that scan; the
  // review screen reads it a page at a time, so there is nothing to reload.
  async function openLibrary(card) {
    setActiveId(card.id)
    await window.electron.setActiveLibrary(card.id)
    const current = await window.electron.getScan(card.id)
    if (current) openScan(current)
    else await runScan(card)
  }

  async function runScan(card) {
    setActiveId(card.id)
    setScanningId(card.id)
    setError(null)
    setScanProgress(null)
    setEnrichProgress(null)
    setView('scanning')
    try {
      await window.electron.setActiveLibrary(card.id)
      // Cancelled before anything was stored leaves the scan the library
      // already had — or, for a first scan, none, and then there is nothing
      // to open.
      const current = await window.electron.scanLibrary(card.id)
      if (current) openScan(current)
      else await goHome()
    } catch (err) {
      setError(err.message)
      await goHome()
    } finally {
      setScanningId(null)
    }
  }

  // One folder dropped onto the library screen. A refusal — not inside this
  // library, a file, no scan yet to keep the rest of — leaves the library
  // exactly as it was, so the error is shown there rather than on the home
  // screen a failed full scan falls back to.
  async function runFolderScan(card, folder) {
    setScanningId(card.id)
    setError(null)
    setScanProgress(null)
    setEnrichProgress(null)
    setView('scanning')
    try {
      openScan(await window.electron.scanFolder(card.id, folder))
    } catch (err) {
      setError(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setView('library')
    } finally {
      setScanningId(null)
    }
  }

  // Discarding the scan wipes carryOverFrom's memory, so every item is
  // identified again rather than skipped as already-resolved — the fix for a
  // match that carried a wrong answer forward across every rescan since. The
  // provider cache is left alone: anything it already has still answers
  // instantly, so this stays cheap even for a library that is mostly right.
  async function runDiscardRescan(card) {
    await window.electron.clearScan(card.id)
    await runScan(card)
  }

  // The two-step reset from Library Settings, collapsed into one button:
  // clear the provider cache too, so a wrong *cached* answer — not just a
  // wrong match carried forward — cannot be reused either. Expensive: every
  // item is re-fetched from the provider, one request a second.
  async function runHardRescan(card) {
    await window.electron.clearCache(card.id)
    await window.electron.clearScan(card.id)
    await runScan(card)
  }

  function openSettings(card) {
    setActiveId(card.id)
    setView('settings')
  }

  async function handleAdded({ library, created }) {
    setAdding(false)
    const next = await refreshCards()
    setActiveId(library.id)
    await window.electron.setActiveLibrary(library.id)
    // A library the user has just created has nothing in it yet; a root that
    // turned out to already be a library is one they meant to open.
    const card = next.find(c => c.id === library.id)
    if (!created && card?.scanId) openLibrary(card)
  }

  async function handleRemove() {
    await window.electron.removeLibrary(activeId)
    setActiveId(null)
    setScan(null)
    await goHome()
  }

  async function handleDiscardScan() {
    if (!activeId) return
    await window.electron.clearScan(activeId)
    setScan(null)
    await refreshCards()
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

  return (
    <div className="app">
      {view === 'home' && (
        <HomeView
          cards={cards}
          theme={theme}
          error={error}
          onThemeChange={setTheme}
          onAdd={() => setAdding(true)}
          onOpen={openLibrary}
          onScan={runScan}
          onSettings={openSettings}
        />
      )}
      {view === 'settings' && active && (
        <LibrarySettings
          card={active}
          onBack={goHome}
          onSaved={refreshCards}
          onRemoved={handleRemove}
          onDiscardScan={handleDiscardScan}
          onHistory={() => setView('history')}
        />
      )}
      {view === 'history' && (
        <HistoryView libraryId={activeId} onBack={() => setView(active ? 'settings' : 'home')} />
      )}
      {view === 'scanning' && (
        <ScanView
          scanProgress={scanProgress}
          onCancel={() => window.electron.cancelScan(activeId)}
        />
      )}
      {view === 'library' && scan && (
        <LibraryView
          libraryId={activeId}
          scanId={scan.scanId}
          total={scan.total}
          skipped={scan.skipped}
          scanInfo={scanInfo}
          scanning={scanningId === activeId}
          enrichProgress={enrichProgress}
          onExecute={requestExecute}
          onRescan={mode => {
            if (!active) return
            if (mode === 'hard') return runHardRescan(active)
            if (mode === 'discard') return runDiscardRescan(active)
            return runScan(active)
          }}
          onScanFolder={folder => active && runFolderScan(active, folder)}
          partial={partial}
          onDismissPartial={() => setPartial(null)}
          onBack={goHome}
          onStopEnriching={() => window.electron.cancelScan(activeId)}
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
      {adding && (
        <AddLibrary
          types={types}
          onCancel={() => setAdding(false)}
          onAdded={handleAdded}
        />
      )}
      {confirming && (
        <ConfirmMoves
          items={confirming}
          type={activeType}
          onCancel={() => setConfirming(null)}
          onConfirm={handleExecute}
        />
      )}
      {view === 'summary' && (
        <SummaryView
          results={results}
          batchId={lastBatchId}
          libraryId={activeId}
          remainingIssues={remainingIssues}
          onContinue={handleContinue}
          onBack={goHome}
        />
      )}
    </div>
  )
}
