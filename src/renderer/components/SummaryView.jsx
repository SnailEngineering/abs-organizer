import React from 'react'

export default function SummaryView({ results, remainingIssues, onContinue, onBack }) {
  const moved   = results.filter(r => r.status === 'moved')
  const skipped = results.filter(r => r.status === 'skipped')
  const failed  = results.filter(r => r.status === 'error')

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

      {moved.length > 0 && (
        <p className="log-note">Move log appended to moves.log in your library folder.</p>
      )}

      <div className="summary-actions">
        <button className="primary" onClick={onContinue}>
          {remainingIssues > 0
            ? `Back to library (${remainingIssues} issue${remainingIssues !== 1 ? 's' : ''} remaining)`
            : 'Back to library'}
        </button>
        <button onClick={onBack}>Library config</button>
      </div>
    </div>
  )
}
