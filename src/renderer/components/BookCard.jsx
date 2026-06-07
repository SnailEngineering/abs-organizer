import React from 'react'

const SEVERITY_CLASS = { error: 'sev-error', warning: 'sev-warning', info: 'sev-info' }

export default function BookCard({ book, approved, onToggle, onEdit }) {
  const { path: from, proposedPath: to, metadata, issues, confidence } = book
  const hasIssues = issues?.length > 0
  const canFix = book.changed && !!to

  let cardClass = 'book-card'
  if (!hasIssues) cardClass += ' clean'
  else if (canFix && approved) cardClass += ' has-issues approved'
  else cardClass += ' has-issues'

  return (
    <div className={cardClass}>
      {metadata?.coverUrl ? (
        <img className="cover-img" src={metadata.coverUrl} alt={metadata.title} loading="lazy" />
      ) : (
        <div className="cover-placeholder">📚</div>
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

        {hasIssues && (
          <div className="badges">
            {issues.map(issue => (
              <span key={issue.code} className={`badge ${SEVERITY_CLASS[issue.severity] ?? ''}`}>
                {issue.label}
              </span>
            ))}
          </div>
        )}

        <div className="paths">
          <div className="path-line">{from}</div>
          {canFix && (
            <>
              <div className="path-arrow">↓</div>
              <div className="path-line to">{to}</div>
            </>
          )}
        </div>

        {canFix && (
          <div className="confidence-line">
            {Math.round((confidence ?? 0) * 100)}% match confidence
          </div>
        )}
      </div>

      <div className="card-right">
        {!hasIssues && <span className="clean-badge">✓</span>}
        {hasIssues && !canFix && <span className="no-fix-note">No fix found</span>}
        {canFix && (
          <button
            className={`card-action-btn ${approved ? 'btn-skip' : 'btn-approve'}`}
            onClick={onToggle}
          >
            {approved ? 'Skip' : 'Approve'}
          </button>
        )}
        {onEdit && (
          <button className="card-edit-btn" onClick={onEdit}>Edit</button>
        )}
      </div>
    </div>
  )
}
