const fs = require('fs')
const path = require('path')

// Each move is journaled to moves.log as a single entry:
//   { batchId, from, to, status: 'planned'|'moved'|'failed'|'skipped',
//     timestamp, reason? }
// Entries start as 'planned' at batch start and are updated in place as each
// move completes — so a crash mid-batch still leaves an accurate journal of
// what was attempted, what landed, and what didn't.

function moveLogPath(libraryPath) {
  return path.join(libraryPath, 'moves.log')
}

function readLog(libraryPath) {
  try {
    return JSON.parse(fs.readFileSync(moveLogPath(libraryPath), 'utf8'))
  } catch {
    return []
  }
}

function writeLog(libraryPath, entries) {
  fs.writeFileSync(moveLogPath(libraryPath), JSON.stringify(entries, null, 2))
}

function newBatchId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function planBatch(libraryPath, proposals) {
  const batchId = newBatchId()
  const ts = new Date().toISOString()
  const existing = readLog(libraryPath)
  const planned = proposals.map(p => ({
    batchId,
    from: p.path,
    to: p.proposedPath ?? null,
    status: 'planned',
    timestamp: ts,
  }))
  writeLog(libraryPath, [...existing, ...planned])
  return batchId
}

function updateEntry(libraryPath, batchId, from, patch) {
  const entries = readLog(libraryPath)
  const idx = entries.findIndex(e => e.batchId === batchId && e.from === from && e.status === 'planned')
  if (idx === -1) return
  entries[idx] = { ...entries[idx], ...patch, timestamp: new Date().toISOString() }
  writeLog(libraryPath, entries)
}

async function moveFolder(proposal, libraryPath, batchId) {
  const { path: from, proposedPath: to } = proposal

  if (!to || from === to) {
    const result = { from, to, status: 'skipped', reason: 'no change' }
    if (libraryPath && batchId) updateEntry(libraryPath, batchId, from, result)
    return result
  }

  try {
    fs.mkdirSync(path.dirname(to), { recursive: true })

    if (fs.existsSync(to)) {
      const result = { from, to, status: 'error', reason: 'destination already exists' }
      if (libraryPath && batchId) updateEntry(libraryPath, batchId, from, { ...result, status: 'failed' })
      return result
    }

    fs.renameSync(from, to)
    pruneEmptyAncestors(path.dirname(from), 2)

    const result = { from, to, status: 'moved', timestamp: new Date().toISOString() }
    if (libraryPath && batchId) updateEntry(libraryPath, batchId, from, result)
    return result
  } catch (err) {
    const result = { from, to, status: 'error', reason: err.message }
    if (libraryPath && batchId) updateEntry(libraryPath, batchId, from, { ...result, status: 'failed' })
    return result
  }
}

function pruneEmptyAncestors(dir, levels) {
  if (levels <= 0) return
  try {
    if (fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir)
      pruneEmptyAncestors(path.dirname(dir), levels - 1)
    }
  } catch {
    // ignore — dir may already be gone or protected
  }
}

module.exports = { moveFolder, planBatch, readLog, moveLogPath }
