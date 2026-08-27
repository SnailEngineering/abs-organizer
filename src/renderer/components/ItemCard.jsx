import React from 'react'
import PathDiff from './PathDiff'
import { valueAt } from '../../shared/fields.mjs'
import { fileMoves } from '../../shared/sidecars.mjs'

const SEVERITY_CLASS = { error: 'sev-error', warning: 'sev-warning', info: 'sev-info' }

// Paths here are library-relative and shown by name only; the folder they sit
// in is what PathDiff above them is already saying.
const basename = p => String(p ?? '').split(/[\\/]/).pop()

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

  // Which metadata fills the card's three slots is the type's answer: a book
  // shows its series and its author, a film its year and its director. The
  // card itself knows neither.
  const card = type?.card ?? {}
  const pill = valueAt(metadata, card.pill)
  const pillDetail = valueAt(metadata, card.pillDetail?.field)
  const byline = valueAt(metadata, card.byline)

  // An item that is a file moves more than itself: its subtitles, its .nfo,
  // its artwork all travel with it and are renamed to match. Approving is
  // still one decision about the item — these rows say what that decision
  // actually touches, because it is more than the line above them shows.
  const files = item.kind === 'file'
    ? fileMoves({ from: item.relativePath, to: item.proposedRelativePath, sidecars: item.sidecars })
    : []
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
        <div className="cover-placeholder" aria-hidden="true">{card.placeholder ?? '📁'}</div>
      )}

      <div className="card-body">
        {metadata ? (
          <>
            <div className="item-title-line">
              <span className="item-title">
                {valueAt(metadata, card.title ?? 'title') || item.folderName}
              </span>
              {pill && (
                <span className="item-series">
                  {pill}{pillDetail ? ` ${card.pillDetail.prefix ?? ''}${pillDetail}` : ''}
                </span>
              )}
            </div>
            <div className="item-author">{byline ?? '—'}</div>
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

        {files.length > 1 && (
          <div className="item-files">
            <span className="item-files-label">
              {canFix ? `Moves ${files.length} files together` : `${files.length} files`}
            </span>
            {files.map(file => (
              <div className="item-file" key={file.from}>
                <code className="item-file-from">{basename(file.from)}</code>
                {canFix && file.to && basename(file.to) !== basename(file.from) && (
                  <code className="item-file-to">{basename(file.to)}</code>
                )}
              </div>
            ))}
          </div>
        )}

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
