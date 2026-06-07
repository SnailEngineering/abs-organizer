import React from 'react'
import ProposalCard from './ProposalCard'

export default function ProposalList({ proposals, approved, onApproveChange, onExecute, onBack, error }) {
  function toggle(path) {
    const next = new Set(approved)
    next.has(path) ? next.delete(path) : next.add(path)
    onApproveChange(next)
  }

  function approveAll() {
    onApproveChange(new Set(proposals.map(p => p.path)))
  }

  function skipAll() {
    onApproveChange(new Set())
  }

  return (
    <div className="proposals-view">
      <div className="proposals-header">
        <h2>{proposals.length} proposal{proposals.length !== 1 ? 's' : ''}</h2>
        <div className="header-actions">
          <button onClick={approveAll}>Approve all</button>
          <button onClick={skipAll}>Skip all</button>
          <button onClick={onBack}>← Back</button>
          <button
            className="primary"
            onClick={onExecute}
            disabled={approved.size === 0}
          >
            Move {approved.size} folder{approved.size !== 1 ? 's' : ''}
          </button>
        </div>
      </div>

      {error && <p className="error-msg" style={{ padding: '0.5rem 1.25rem' }}>{error}</p>}

      <div className="proposals-list">
        {proposals.length === 0 && (
          <p className="proposals-empty">No changes needed — library looks clean!</p>
        )}
        {proposals.map(p => (
          <ProposalCard
            key={p.path}
            proposal={p}
            approved={approved.has(p.path)}
            onToggle={() => toggle(p.path)}
          />
        ))}
      </div>
    </div>
  )
}
