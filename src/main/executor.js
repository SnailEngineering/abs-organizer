const fs = require('fs')
const path = require('path')
const { isInsideRoot } = require('./paths')

// moves.log is an append-only event journal, one JSON object per line:
//   { event: 'planned'|'moved'|'failed'|'skipped'|'undone',
//     batchId, from, to, timestamp, reason?, reverses? }
//
// Every move is announced as `planned` before the batch runs and settled with
// a second event afterwards, so a crash mid-batch still leaves an accurate
// record of what was attempted and what landed. Readers fold the events back
// into one current state per move.
//
// It was previously a single JSON array rewritten in full for every entry:
// O(n^2) whole-file writes across a network mount for a large batch, each one
// a truncate-then-write that would take the entire move history down with a
// crash, and with it every past batch's undo. Appending a line cannot destroy
// what is already on disk.

const LOG_NAME = 'moves.log'
const TERMINAL = new Set(['moved', 'failed', 'skipped', 'undone'])

function moveLogPath(libraryPath) {
  return path.join(libraryPath, LOG_NAME)
}

function readRaw(libraryPath) {
  let text
  try {
    text = fs.readFileSync(moveLogPath(libraryPath), 'utf8')
  } catch {
    return []
  }

  const trimmed = text.trim()
  if (!trimmed) return []

  // Logs written before the switch to line-delimited events are a single
  // JSON array. Read them so history and undo keep working across the change.
  if (trimmed.startsWith('[')) {
    try {
      const legacy = JSON.parse(trimmed)
      return Array.isArray(legacy)
        ? legacy.map(e => ({ ...e, event: e.event ?? e.status ?? 'planned' }))
        : []
    } catch {
      return []
    }
  }

  const events = []
  for (const line of trimmed.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try { events.push(JSON.parse(s)) } catch { /* skip a torn trailing line */ }
  }
  return events
}

// Fold the event stream into one entry per (batch, source), latest state
// winning. A `planned` that never received a terminal event stays `planned`,
// which is exactly how an interrupted batch should read.
function readLog(libraryPath) {
  const byKey = new Map()
  for (const e of readRaw(libraryPath)) {
    if (!e || !e.from) continue
    const key = `${e.batchId ?? ''} ${e.from}`
    const prev = byKey.get(key)
    const status = e.event ?? e.status ?? 'planned'
    if (prev && TERMINAL.has(prev.status) && !TERMINAL.has(status)) continue
    byKey.set(key, {
      batchId: e.batchId,
      from: e.from,
      to: e.to ?? prev?.to ?? null,
      status,
      timestamp: e.timestamp,
      plannedAt: prev?.plannedAt ?? (status === 'planned' ? e.timestamp : undefined),
      reason: e.reason,
      reverses: e.reverses ?? prev?.reverses,
    })
  }
  return [...byKey.values()]
}

function appendEvents(libraryPath, events) {
  if (!libraryPath || events.length === 0) return
  const payload = events.map(e => JSON.stringify(e)).join('\n') + '\n'
  // One append of one complete buffer: the kernel will not interleave it with
  // another writer, and a failure leaves prior lines untouched.
  fs.appendFileSync(moveLogPath(libraryPath), payload)
}

function newBatchId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function planBatch(libraryPath, proposals) {
  const batchId = newBatchId()
  const timestamp = new Date().toISOString()
  appendEvents(libraryPath, proposals.map(p => ({
    event: 'planned',
    batchId,
    from: p.path,
    to: p.proposedPath ?? null,
    timestamp,
  })))
  return batchId
}

function record(libraryPath, batchId, entry) {
  if (!libraryPath || !batchId) return
  appendEvents(libraryPath, [{ ...entry, batchId, timestamp: new Date().toISOString() }])
}

async function moveFolder(proposal, libraryPath, batchId) {
  const { path: from, proposedPath: to } = proposal

  if (!to || from === to) {
    record(libraryPath, batchId, { event: 'skipped', from, to, reason: 'no change' })
    return { from, to, status: 'skipped', reason: 'no change' }
  }

  try {
    fs.mkdirSync(path.dirname(to), { recursive: true })

    if (fs.existsSync(to)) {
      record(libraryPath, batchId, { event: 'failed', from, to, reason: 'destination already exists' })
      return { from, to, status: 'error', reason: 'destination already exists' }
    }

    fs.renameSync(from, to)
    pruneEmptyAncestors(path.dirname(from), libraryPath, 2)

    record(libraryPath, batchId, { event: 'moved', from, to })
    return { from, to, status: 'moved', timestamp: new Date().toISOString() }
  } catch (err) {
    record(libraryPath, batchId, { event: 'failed', from, to, reason: err.message })
    return { from, to, status: 'error', reason: err.message }
  }
}

// Tidy up the author or series folder a book just vacated. Bounded by the
// library root: an unguarded walk upwards from an arbitrary path has no
// business calling rmdir, even where the current call sites cannot reach
// past it.
function pruneEmptyAncestors(dir, libraryPath, levels) {
  if (levels <= 0) return
  if (!libraryPath) return
  if (!isInsideRoot(dir, libraryPath)) return
  if (path.resolve(dir) === path.resolve(libraryPath)) return

  try {
    if (fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir)
      pruneEmptyAncestors(path.dirname(dir), libraryPath, levels - 1)
    }
  } catch {
    // ignore — dir may already be gone or protected
  }
}

module.exports = { moveFolder, planBatch, readLog, readRaw, appendEvents, moveLogPath }
