import React, { useState, useEffect } from 'react'
import ConfirmButton from './ConfirmButton'
import useUndoProgress from './useUndoProgress'

function formatTimestamp(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

// A batch can be a few thousand tracks. Opening one should not lay out every
// row of it at once.
const SHOWN_PER_BATCH = 300

const STATUS_LABEL = {
  moved: 'moved',
  undone: 'undone',
  failed: 'failed',
  skipped: 'skipped',
  planned: 'not run',
}

function BatchEntries({ entries }) {
  const shown = entries.slice(0, SHOWN_PER_BATCH)
  return (
    <ul className="history-entries">
      {shown.map((e, i) => (
        <li key={`${e.from}-${i}`} className={`history-entry status-${e.status}`}>
          <span className="history-entry-status">{STATUS_LABEL[e.status] ?? e.status}</span>
          <code title={e.from}>{e.relFrom}</code>
          {e.relTo && <><span aria-hidden="true">→</span><code title={e.to}>{e.relTo}</code></>}
          {e.reason && <span className="history-entry-reason">{e.reason}</span>}
        </li>
      ))}
      {entries.length > shown.length && (
        <li className="history-entry more">and {(entries.length - shown.length).toLocaleString()} more — all of them are in moves.log</li>
      )}
    </ul>
  )
}

export default function HistoryView({ libraryId, onBack }) {
  const [batches, setBatches] = useState(null)
  const [busy, setBusy] = useState(null) // batchId currently being undone
  const [open, setOpen] = useState(() => new Set())
  const [result, setResult] = useState(null)
  const undoProgress = useUndoProgress(busy)

  useEffect(() => { reload() }, [])

  async function reload() {
    const b = await window.electron.listHistory(libraryId)
    setBatches(b)
  }

  function toggle(batchId) {
    setOpen(prev => {
      const next = new Set(prev)
      if (next.has(batchId)) next.delete(batchId)
      else next.add(batchId)
      return next
    })
  }

  async function handleUndo(batchId) {
    setBusy(batchId)
    undoProgress.reset()
    const out = await window.electron.undoBatch(libraryId, batchId)
    setBusy(null)
    setResult({
      batchId,
      undone: out.filter(r => r.status === 'undone').length,
      total: out.length,
      failed: out.filter(r => r.status !== 'undone'),
      unjournalled: out.filter(r => r.journalError).length,
    })
    await reload()
  }

  return (
    <div className="history-view">
      <div className="library-header">
        <div className="library-title-row">
          <button className="back-btn" onClick={onBack} title="Back" aria-label="Back">←</button>
          <div>
            <div className="library-stats">Move history</div>
            <div className="library-sub-stats">
              {batches ? `${batches.length} batch${batches.length === 1 ? '' : 'es'}` : 'Loading…'}
            </div>
          </div>
        </div>
      </div>

      {result && (
        <div className="undo-result" role="status">
          Reverted {result.undone} of {result.total} moves.
          {result.failed.length > 0 && (
            <div className="failures">
              {result.failed.map((r, i) => (
                <div key={i} className="failure-row">
                  <code title={r.relFrom}>{r.relFrom ?? 'unknown path'}</code>
                  <span>{r.reason ?? 'not reverted'}</span>
                </div>
              ))}
            </div>
          )}
          {result.unjournalled > 0 && (
            <small> {result.unjournalled} could not be written to moves.log, so this list may still show them as moved.</small>
          )}
        </div>
      )}

      <div className="history-list">
        {batches?.length === 0 && (
          <p className="list-empty">No moves have been performed yet.</p>
        )}
        {batches?.map(b => {
          const expanded = open.has(b.batchId)
          return (
            <div key={b.batchId} className="history-batch">
              <div className="history-row">
                <div>
                  <div className="history-when">{formatTimestamp(b.firstTimestamp)}</div>
                  <div className="history-counts">
                    {b.counts.moved} moved
                    {b.counts.failed ? ` · ${b.counts.failed} failed` : ''}
                    {b.counts.skipped ? ` · ${b.counts.skipped} skipped` : ''}
                    {b.counts.undone ? ` · ${b.counts.undone} undone` : ''}
                  </div>
                </div>
                <div className="history-actions">
                  <button
                    className="link-btn"
                    aria-expanded={expanded}
                    aria-controls={`batch-${b.batchId}`}
                    onClick={() => toggle(b.batchId)}
                  >
                    {expanded ? 'Hide' : 'Show'} {b.entries.length === 1 ? 'move' : `${b.entries.length} moves`}
                  </button>
                  {b.undoable && (
                    <ConfirmButton
                      onConfirm={() => handleUndo(b.batchId)}
                      busy={busy === b.batchId}
                      busyLabel={undoProgress.label}
                      confirmLabel={`Confirm revert of ${b.counts.moved}`}
                    >
                      Undo {b.counts.moved} move{b.counts.moved !== 1 ? 's' : ''}
                    </ConfirmButton>
                  )}
                </div>
              </div>
              {expanded && (
                <div id={`batch-${b.batchId}`}>
                  <BatchEntries entries={b.entries} />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
