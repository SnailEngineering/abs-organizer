import React, { useEffect, useRef } from 'react'
import PathDiff from './PathDiff'

// Last stop before anything moves on disk. Pressing "Fix N items" used to
// start renaming folders on the NAS immediately; for a bulk, hard-to-inspect
// filesystem operation one deliberate confirmation is worth the extra click.
//
// It states the scale, calls out the parts worth a second look, and shows the
// moves themselves rather than only a count.

const PREVIEW_LIMIT = 40
const LOW_CONFIDENCE = 0.8

export default function ConfirmMoves({ books, onCancel, onConfirm }) {
  const ref = useRef(null)

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    ref.current?.querySelector('button')?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const uncertain = books.filter(b => (b.confidence ?? 0) < LOW_CONFIDENCE)
  const noAsin = books.filter(b => !b.metadata?.asin)
  const preview = books.slice(0, PREVIEW_LIMIT)

  return (
    <div className="drawer-backdrop" onClick={onCancel}>
      <div
        className="confirm-modal"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Confirm moves"
        onClick={e => e.stopPropagation()}
      >
        <div className="drawer-header">
          <h3>Move {books.length} folder{books.length !== 1 ? 's' : ''}?</h3>
          <button onClick={onCancel}>Close</button>
        </div>

        <p className="confirm-lead">
          This renames and relocates folders in your library. Files inside each book
          folder are never touched. Every move is journaled to <code>moves.log</code> and
          can be reverted from Move history.
        </p>

        {(uncertain.length > 0 || noAsin.length > 0) && (
          <div className="confirm-warnings">
            {uncertain.length > 0 && (
              <div>
                <strong>{uncertain.length}</strong> {uncertain.length === 1 ? 'match is' : 'matches are'} below
                {' '}{Math.round(LOW_CONFIDENCE * 100)}% confidence.
              </div>
            )}
            {noAsin.length > 0 && (
              <div>
                <strong>{noAsin.length}</strong> {noAsin.length === 1 ? 'book has' : 'books have'} no
                Audible ID, so {noAsin.length === 1 ? 'it was' : 'they were'} identified by title search alone.
              </div>
            )}
          </div>
        )}

        <div className="confirm-list">
          {preview.map(b => (
            <div key={b.path} className="confirm-row">
              <PathDiff from={b.relativePath} to={b.proposedRelativePath} />
            </div>
          ))}
          {books.length > preview.length && (
            <p className="confirm-more">…and {books.length - preview.length} more.</p>
          )}
        </div>

        <div className="drawer-actions">
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" onClick={onConfirm}>
            Move {books.length} folder{books.length !== 1 ? 's' : ''}
          </button>
        </div>
      </div>
    </div>
  )
}
