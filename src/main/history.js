const fs = require('fs')
const path = require('path')
const { readLog, appendEvents } = require('./executor')
const { isInsideRoot } = require('./paths')

// List past batches summarised from moves.log. Each batch reports the
// timestamp, move counts by status, and whether any entries are still
// reversible (status 'moved' with a destination that still exists).
function listBatches(libraryPath) {
  if (!libraryPath) return []
  const entries = readLog(libraryPath)
  const byBatch = new Map()
  for (const e of entries) {
    if (!e.batchId) continue
    const started = e.plannedAt ?? e.timestamp
    const b = byBatch.get(e.batchId) ?? {
      batchId: e.batchId,
      firstTimestamp: started,
      counts: { moved: 0, failed: 0, skipped: 0, planned: 0, undone: 0 },
      entries: [],
    }
    if (started && started < b.firstTimestamp) b.firstTimestamp = started
    b.counts[e.status] = (b.counts[e.status] ?? 0) + 1
    b.entries.push(e)
    byBatch.set(e.batchId, b)
  }
  return [...byBatch.values()]
    .map(b => ({ ...b, undoable: b.entries.some(e => e.status === 'moved') }))
    .sort((a, b) => b.firstTimestamp.localeCompare(a.firstTimestamp))
}

// Build an undo plan for a batch. For each 'moved' entry, validate the
// reversal: dest must currently exist, source path must be free, and
// both paths must be inside the library root.
function planUndo(libraryPath, batchId) {
  const entries = readLog(libraryPath)
  const moves = entries.filter(e => e.batchId === batchId && e.status === 'moved')

  return moves.map(e => {
    const undoFrom = e.to
    const undoTo = e.from
    if (!isInsideRoot(undoFrom, libraryPath)) return { entry: e, ok: false, reason: 'current path outside library root' }
    if (!isInsideRoot(undoTo, libraryPath)) return { entry: e, ok: false, reason: 'original path outside library root' }
    if (!fs.existsSync(undoFrom)) return { entry: e, ok: false, reason: 'folder no longer at recorded location' }
    if (fs.existsSync(undoTo)) return { entry: e, ok: false, reason: 'original location is occupied' }
    return { entry: e, ok: true, undoFrom, undoTo }
  })
}

function appendUndoneEntries(libraryPath, results) {
  const timestamp = new Date().toISOString()
  const events = []
  for (const r of results) {
    // Settle the original move so it stops counting as reversible, then
    // record the reversal itself under its own batch.
    if (r.ok) {
      events.push({
        event: 'undone',
        batchId: r.entry.batchId,
        from: r.entry.from,
        to: r.entry.to,
        timestamp,
      })
    }
    events.push({
      event: r.ok ? 'undone' : 'failed',
      batchId: `undo-${r.entry.batchId}`,
      from: r.undoFrom ?? r.entry.to,
      to: r.undoTo ?? r.entry.from,
      timestamp,
      reason: r.ok ? undefined : r.reason,
      reverses: r.entry.batchId,
    })
  }
  appendEvents(libraryPath, events)
}

function executeUndo(libraryPath, batchId) {
  const plan = planUndo(libraryPath, batchId)
  const results = plan.map(item => {
    if (!item.ok) return item
    try {
      fs.mkdirSync(path.dirname(item.undoTo), { recursive: true })
      fs.renameSync(item.undoFrom, item.undoTo)
      return { ...item, status: 'undone' }
    } catch (err) {
      return { ...item, ok: false, reason: err.message }
    }
  })
  appendUndoneEntries(libraryPath, results)
  return results
}

module.exports = { listBatches, planUndo, executeUndo }
