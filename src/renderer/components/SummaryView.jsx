import React, { useState } from 'react'
import ConfirmButton from './ConfirmButton'
import useUndoProgress from './useUndoProgress'

export default function SummaryView({ results, batchId, libraryId, remainingIssues, onContinue, onBack }) {
  const moved   = results.filter(r => r.status === 'moved')
  const skipped = results.filter(r => r.status === 'skipped')
  const failed  = results.filter(r => r.status === 'error')
  // Moved, but moves.log could not record it — so undo cannot see it.
  const unjournalled = results.filter(r => r.journalError)

  const [undoing, setUndoing] = useState(false)
  const [undoResults, setUndoResults] = useState(null)
  const undoProgress = useUndoProgress(batchId)

  async function handleUndo() {
    setUndoing(true)
    undoProgress.reset()
    const out = await window.electron.undoBatch(libraryId, batchId)
    setUndoResults(out)
    setUndoing(false)
  }

  const remainingToUndo = undoResults
    ? undoResults.filter(r => r.status !== 'undone').length
    : moved.length
  // Still offered after a partial revert, so the failures can be retried once
  // whatever blocked them is out of the way.
  const canUndo = batchId && remainingToUndo > 0

  return (
    <div className="summary-view">
      <h2>Done</h2>

      <div className="stat-row">
        <div className="stat-box success">
          {moved.length}
          <small>moved</small>
        </div>
        <div className="stat-box warning">
          {skipped.length}
          <small>skipped</small>
        </div>
        {failed.length > 0 && (
          <div className="stat-box danger">
            {failed.length}
            <small>failed</small>
          </div>
        )}
      </div>

      {failed.length > 0 && (
        <div className="failures">
          <h3>Errors</h3>
          {failed.map((r, i) => (
            <div key={i} className="failure-row">
              <code>{r.from}</code>
              <span>{r.reason}</span>
            </div>
          ))}
        </div>
      )}

      {unjournalled.length > 0 && (
        <div className="notice notice-warning">
          <strong>{unjournalled.length}</strong> {unjournalled.length === 1 ? 'move was' : 'moves were'} made
          but could not be written to moves.log, so undo cannot reverse {unjournalled.length === 1 ? 'it' : 'them'}.
          Note where {unjournalled.length === 1 ? 'it' : 'they'} went before leaving this screen.
          {unjournalled.map((r, i) => (
            <div key={i} className="failure-row">
              <code>{r.from}</code> → <code>{r.to}</code>
            </div>
          ))}
        </div>
      )}

      {moved.length > unjournalled.length && (
        <p className="log-note">Move log appended to moves.log in your library folder.</p>
      )}

      {undoResults && (
        <div className="undo-result">
          Reverted {undoResults.filter(r => r.status === 'undone').length} of {undoResults.length} moves.
          {undoResults.some(r => r.status !== 'undone') && (
            <div className="failures">
              {undoResults.filter(r => r.status !== 'undone').map((r, i) => (
                <div key={i} className="failure-row">
                  <code title={r.relFrom}>{r.relFrom ?? 'unknown path'}</code>
                  <span>{r.reason ?? 'not reverted'}</span>
                </div>
              ))}
            </div>
          )}
          {undoResults.some(r => r.journalError) && (
            <small> Some reverts could not be written to moves.log, so history may still list them as moved.</small>
          )}
        </div>
      )}

      <div className="summary-actions">
        <button className="primary" onClick={onContinue}>
          {remainingIssues > 0
            ? `Back to library (${remainingIssues} issue${remainingIssues !== 1 ? 's' : ''} remaining)`
            : 'Back to library'}
        </button>
        <button onClick={onBack}>All libraries</button>
        {canUndo && (
          <ConfirmButton
            onConfirm={handleUndo}
            busy={undoing}
            busyLabel={undoProgress.label}
            confirmLabel={`Confirm revert of ${remainingToUndo}`}
          >
            {undoResults ? `Retry ${remainingToUndo} revert${remainingToUndo !== 1 ? 's' : ''}` : `Undo ${moved.length} move${moved.length !== 1 ? 's' : ''}`}
          </ConfirmButton>
        )}
      </div>
    </div>
  )
}
