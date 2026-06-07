import React from 'react'

export default function ProposalCard({ proposal, approved, onToggle }) {
  const { path: from, proposedPath: to, metadata, confidence, classification } = proposal

  const confClass = confidence >= 0.8 ? 'high' : confidence >= 0.5 ? 'medium' : 'low'
  const pct = Math.round(confidence * 100)

  return (
    <div className={`proposal-card ${approved ? 'approved' : 'skipped'}`}>
      {metadata?.coverUrl ? (
        <img className="cover-img" src={metadata.coverUrl} alt={metadata.title} />
      ) : (
        <div className="cover-placeholder">📚</div>
      )}

      <div className="card-body">
        <div className="badges">
          <span className={`badge badge-${classification}`}>{classification.replace(/_/g, ' ')}</span>
          <span className={`badge badge-conf-${confClass}`}>{pct}% match</span>
        </div>

        <div className="paths">
          <div className="path-line">{from}</div>
          <div className="path-arrow">↓</div>
          <div className="path-line to">{to ?? '(no proposal)'}</div>
        </div>

        {metadata && (
          <div className="meta-line">
            {metadata.authors?.[0] ?? 'Unknown author'}
            {metadata.seriesName && (
              <> · {metadata.seriesName}{metadata.seriesPosition ? ` #${metadata.seriesPosition}` : ''}</>
            )}
          </div>
        )}
      </div>

      <button
        className={`card-action ${approved ? 'btn-skip' : 'btn-approve'}`}
        onClick={onToggle}
        disabled={!to}
      >
        {approved ? 'Skip' : 'Approve'}
      </button>
    </div>
  )
}
