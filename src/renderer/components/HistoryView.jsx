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

export default function HistoryView({ libraryId, onBack }) {
  const [batches, setBatches] = useState(null)
  const [busy, setBusy] = useState(null) // batchId currently being undone
  const [result, setResult] = useState(null)
  const undoProgress = useUndoProgress(busy)

  useEffect(() => { reload() }, [])

  async function reload() {
    const b = await window.electron.listHistory(libraryId)
    setBatches(b)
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
      unjournalled: out.filter(r => r.journalError).length,
    })
    await reload()
  }

  return (
    <div className="history-view">
      <div className="library-header">
        <div className="library-title-row">
          <button className="back-btn" onClick={onBack} title="Back">←</button>
          <div>
            <div className="library-stats">Move history</div>
            <div className="library-sub-stats">
              {batches ? `${batches.length} batch${batches.length === 1 ? '' : 'es'}` : 'Loading…'}
            </div>
          </div>
        </div>
      </div>

      {result && (
        <div className="undo-result">
          Reverted {result.undone} of {result.total} moves.
          {result.unjournalled > 0 && (
            <small> {result.unjournalled} could not be written to moves.log, so this list may still show them as moved.</small>
          )}
        </div>
      )}

      <div className="history-list">
        {batches?.length === 0 && (
          <p className="list-empty">No moves have been performed yet.</p>
        )}
        {batches?.map(b => (
          <div key={b.batchId} className="history-row">
            <div>
              <div className="history-when">{formatTimestamp(b.firstTimestamp)}</div>
              <div className="history-counts">
                {b.counts.moved} moved
                {b.counts.failed ? ` · ${b.counts.failed} failed` : ''}
                {b.counts.skipped ? ` · ${b.counts.skipped} skipped` : ''}
                {b.counts.undone ? ` · ${b.counts.undone} undone` : ''}
              </div>
            </div>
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
        ))}
      </div>
    </div>
  )
}
