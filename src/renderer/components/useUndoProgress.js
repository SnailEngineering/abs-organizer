import { useEffect, useState } from 'react'

// How far an undo has got, for the button that started it. Undo yields
// between operations now, so there is something to show while it runs.
export default function useUndoProgress(batchId) {
  const [progress, setProgress] = useState(null)
  useEffect(() => window.electron.onUndoProgress(p => {
    if (p.batchId === batchId) setProgress(p)
  }), [batchId])
  const label = progress ? `Reverting ${progress.current} of ${progress.total}…` : 'Reverting…'
  return { label, reset: () => setProgress(null) }
}
