import React from 'react'
import PathDiff from './PathDiff'

const SEVERITY_CLASS = { error: 'sev-error', warning: 'sev-warning', info: 'sev-info' }

// What each component of a path difference means in plain words, so the card
// says why a move is being proposed rather than leaving the user to compare
// two long strings character by character.
function describeDiff(diff) {
  if (!diff) return []
  const out = []
  if (diff.author) out.push('author folder')
  if (diff.series) out.push('series folder')
  if (diff.number) out.push('series number')
  if (diff.asin) out.push('Audible ID')
  if (diff.padding) out.push('number padding')
  if (diff.title) out.push('title')
  return out
}

export default function BookCard({
  book, approved, onToggle, onEdit, index, focused, onFocus,
  fixable, duplicate, onChooseKeeper,
}) {
  const { metadata, issues, confidence, diff } = book
  const hasIssues = issues?.length > 0
  const canFix = fixable ?? (book.changed && !!book.proposedPath)
  const standDown = duplicate && !duplicate.isKeeper

  let cardClass = 'book-card'
  if (focused) cardClass += ' focused'
  if (standDown) cardClass += ' stood-down'
  if (book.pending) cardClass += ' pending'
  else if (canFix && approved) cardClass += ' has-issues approved'
  else if (hasIssues) cardClass += ' has-issues'
  else cardClass += ' clean'

  return (
    <div className={cardClass} data-index={index} onMouseDown={onFocus}>
      {metadata?.coverUrl ? (
        <img className="cover-img" src={metadata.coverUrl} alt="" loading="lazy" />
      ) : (
        <div className="cover-placeholder" aria-hidden="true">📚</div>
      )}

      <div className="card-body">
        {metadata ? (
          <>
            <div className="book-title-line">
              <span className="book-title">{metadata.title}</span>
              {metadata.seriesName && (
                <span className="book-series">
                  {metadata.seriesName}{metadata.seriesPosition ? ` #${metadata.seriesPosition}` : ''}
                </span>
              )}
            </div>
            <div className="book-author">{metadata.authors?.[0] ?? '—'}</div>
          </>
        ) : (
          <div className="book-title">{book.folderName}</div>
        )}

        {(hasIssues || book.multiDisc || book.edited) && (
          <div className="badges">
            {issues?.map(issue => (
              <span key={issue.code} className={`badge ${SEVERITY_CLASS[issue.severity] ?? ''}`}>
                {issue.label}
              </span>
            ))}
            {book.multiDisc && (
              <span className="badge sev-info">{book.discCount} discs</span>
            )}
            {book.edited && <span className="badge sev-info">Edited</span>}
          </div>
        )}

        <PathDiff
          from={book.relativePath}
          to={canFix ? book.proposedRelativePath : null}
          summary={canFix ? describeDiff(diff) : null}
        />

        {duplicate && (
          <div className="dup-panel">
            <div className="dup-lead">
              {duplicate.count} copies of this book.{' '}
              {duplicate.isKeeper
                ? 'This is the copy that will be fixed.'
                : 'Another copy is the one that will be fixed.'}
            </div>
            {duplicate.others.map(other => (
              <div key={other.path} className="dup-other">
                <code>{other.relativePath}</code>
                <button
                  className="link-btn"
                  onClick={() => onChooseKeeper?.(duplicate.key, other.path)}
                >
                  Keep this one instead
                </button>
              </div>
            ))}
            <div className="dup-note">
              Nothing is deleted — move the copy you want and remove the other yourself.
            </div>
          </div>
        )}
      </div>

      <div className="card-right">
        {book.pending && <span className="pending-note">Looking up…</span>}
        {!book.pending && !hasIssues && !canFix && <span className="clean-badge" title="Correctly filed">✓</span>}
        {standDown && <span className="no-fix-note">Duplicate — standing by</span>}
        {!book.pending && !standDown && hasIssues && !canFix && <span className="no-fix-note">No fix found</span>}
        {canFix && (
          <>
            <button
              className={`card-action-btn ${approved ? 'btn-skip' : 'btn-approve'}`}
              onClick={onToggle}
              aria-pressed={approved}
            >
              {approved ? 'Skip' : 'Approve'}
            </button>
            <span className="confidence-line" title="How certain the book was identified">
              {Math.round((confidence ?? 0) * 100)}% match
            </span>
          </>
        )}
        {onEdit && !book.pending && (
          <button className="card-edit-btn" onClick={onEdit}>Edit</button>
        )}
      </div>
    </div>
  )
}
