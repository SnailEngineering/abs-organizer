import React from 'react'

export default function ScanView({ scanProgress, metadataProgress }) {
  const label = scanProgress?.message ?? 'Starting…'
  const scanPct = scanProgress?.progress ?? 0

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
    </div>
  )
}
