import React from 'react'
import PathDiff from './PathDiff'

const SEVERITY_CLASS = { error: 'sev-error', warning: 'sev-warning', info: 'sev-info' }

// What each component of a path difference means in plain words, so the card
// says why a move is being proposed rather than leaving the user to compare two
// long strings character by character. The words are the media type's — this
// card does not know what an Audible ID is.
function describeDiff(diff, type) {
  if (!diff || !type) return []
  return (type.diffOrder ?? [])
    .filter(key => diff[key])
    .map(key => type.diffLabels?.[key])
    .filter(Boolean)
}

export default function ItemCard({
  item, type, approved, onToggle, onEdit, index, focused, onFocus,
  fixable, duplicate, onChooseKeeper,
}) {
  const { metadata, issues, confidence, diff } = item
  const hasIssues = issues?.length > 0
  const canFix = fixable ?? (item.changed && !!item.proposedPath)
  const standDown = duplicate && !duplicate.isKeeper

  let cardClass = 'item-card'
  if (focused) cardClass += ' focused'
  if (standDown) cardClass += ' stood-down'
  if (item.pending) cardClass += ' pending'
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
            <div className="item-title-line">
              <span className="item-title">{metadata.title}</span>
              {metadata.seriesName && (
                <span className="item-series">
                  {metadata.seriesName}{metadata.seriesPosition ? ` #${metadata.seriesPosition}` : ''}
                </span>
              )}
            </div>
            <div className="item-author">{metadata.authors?.[0] ?? '—'}</div>
          </>
        ) : (
          <div className="item-title">{item.folderName}</div>
        )}

        {(hasIssues || item.multiDisc || item.edited) && (
          <div className="badges">
            {issues?.map(issue => (
              <span key={issue.code} className={`badge ${SEVERITY_CLASS[issue.severity] ?? ''}`}>
                {issue.label}
              </span>
            ))}
            {item.multiDisc && (
              <span className="badge sev-info">{item.discCount} discs</span>
            )}
            {item.edited && <span className="badge sev-info">Edited</span>}
          </div>
        )}

        <PathDiff
          roles={type?.roles}
          from={item.relativePath}
          to={canFix ? item.proposedRelativePath : null}
          summary={canFix ? describeDiff(diff, type) : null}
        />

        {duplicate && (
          <div className="dup-panel">
            <div className="dup-lead">
              {duplicate.count} copies of this item.{' '}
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
        {item.pending && <span className="pending-note">Looking up…</span>}
        {!item.pending && !hasIssues && !canFix && <span className="clean-badge" title="Correctly filed">✓</span>}
        {standDown && <span className="no-fix-note">Duplicate — standing by</span>}
        {!item.pending && !standDown && hasIssues && !canFix && <span className="no-fix-note">No fix found</span>}
        {canFix && (
          <>
            <button
              className={`card-action-btn ${approved ? 'btn-skip' : 'btn-approve'}`}
              onClick={onToggle}
              aria-pressed={approved}
            >
              {approved ? 'Skip' : 'Approve'}
            </button>
            <span className="confidence-line" title="How certain the match was">
              {Math.round((confidence ?? 0) * 100)}% match
            </span>
          </>
        )}
        {onEdit && !item.pending && (
          <button className="card-edit-btn" onClick={onEdit}>Edit</button>
        )}
      </div>
    </div>
  )
}
