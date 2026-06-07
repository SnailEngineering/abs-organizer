import React, { useState } from 'react'

export default function ScanView({ scanProgress, metadataProgress, onCancel }) {
  const label = scanProgress?.message ?? 'Starting…'
  const scanPct = scanProgress?.progress ?? 0
  const [cancelling, setCancelling] = useState(false)

  function handleCancel() {
    setCancelling(true)
    onCancel?.()
  }

  return (
    <div className="scan-view">
      <h2>{label}</h2>

      <div className="progress-block">
        <progress value={scanPct} max={1} />
      </div>

      {metadataProgress && (
        <div className="progress-block">
          <p>Fetching metadata ({metadataProgress.current}/{metadataProgress.total})</p>
          <p className="sub">{metadataProgress.folderName}</p>
          <progress value={metadataProgress.progress} max={1} />
        </div>
      )}

      {onCancel && (
        <div className="scan-actions">
          <button onClick={handleCancel} disabled={cancelling}>
            {cancelling ? 'Stopping…' : 'Cancel scan'}
          </button>
        </div>
      )}
    </div>
  )
}
