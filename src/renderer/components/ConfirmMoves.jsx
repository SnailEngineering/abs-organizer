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

// "Books" → "book". The type names its unit in the plural, which is what the
// home card wants; this dialog talks about one at a time.
const one = type => (type?.unit ?? 'Item').replace(/s$/i, '').toLowerCase()

// What one operation moves: a folder for a book or a film, a file for an
// episode or a track.
const moving = (type, n) => {
  const noun = type?.capabilities?.moves === 'file' ? 'file' : 'folder'
  return `${n} ${noun}${n !== 1 ? 's' : ''}`
}

export default function ConfirmMoves({ items, type, onCancel, onConfirm }) {
  const ref = useRef(null)

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    ref.current?.querySelector('button')?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const uncertain = items.filter(b => (b.confidence ?? 0) < LOW_CONFIDENCE)
  // Identified without the provider's own id — a title search alone.
  const noId = items.filter(b => !b.metadata?.[type?.idField ?? 'id'])
  const preview = items.slice(0, PREVIEW_LIMIT)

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
          <h3>Move {moving(type, items.length)}?</h3>
          <button onClick={onCancel}>Close</button>
        </div>

        <p className="confirm-lead">
          This renames and relocates {type?.capabilities?.moves === 'file' ? 'files' : 'folders'} in your library.{' '}
          {type?.capabilities?.renamesFiles === false &&
            <>Files inside each {one(type)} folder are never touched.{' '}</>}
          Every move is journaled to <code>moves.log</code> and can be reverted from
          Move history.
        </p>

        {(uncertain.length > 0 || noId.length > 0) && (
          <div className="confirm-warnings">
            {uncertain.length > 0 && (
              <div>
                <strong>{uncertain.length}</strong> {uncertain.length === 1 ? 'match is' : 'matches are'} below
                {' '}{Math.round(LOW_CONFIDENCE * 100)}% confidence.
              </div>
            )}
            {noId.length > 0 && (
              <div>
                <strong>{noId.length}</strong> {noId.length === 1 ? `${one(type)} has` : 'items have'} no
                {' '}{type?.idLabel ?? 'provider ID'}, so {noId.length === 1 ? 'it was' : 'they were'} identified
                by title search alone.
              </div>
            )}
          </div>
        )}

        <div className="confirm-list">
          {preview.map(b => (
            <div key={b.path} className="confirm-row">
              <PathDiff from={b.relativePath} to={b.proposedRelativePath} roles={type?.roles} />
            </div>
          ))}
          {items.length > preview.length && (
            <p className="confirm-more">…and {items.length - preview.length} more.</p>
          )}
        </div>

        <div className="drawer-actions">
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" onClick={onConfirm}>
            Move {moving(type, items.length)}
          </button>
        </div>
      </div>
    </div>
  )
}
