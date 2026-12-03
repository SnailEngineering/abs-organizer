const fs = require('fs')
const path = require('path')
const { readLog, appendEvents, pruneEmptyAncestors } = require('./executor')
const { isInsideRoot } = require('./paths')
const { sameEntry } = require('./preflight')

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

// Whether one recorded move can be put back: the destination has to still be
// there, the original path has to be free, and both have to be inside the
// library root.
function checkOne(entry, libraryPath) {
  const undoFrom = entry.to
  const undoTo = entry.from
  const what = entry.kind === 'file' ? 'file' : 'folder'

  if (!isInsideRoot(undoFrom, libraryPath)) return { entry, ok: false, reason: 'current path outside library root' }
  if (!isInsideRoot(undoTo, libraryPath)) return { entry, ok: false, reason: 'original path outside library root' }
  if (!fs.existsSync(undoFrom)) return { entry, ok: false, reason: `${what} no longer at recorded location` }
  // On a case-insensitive volume the original of a capitalisation fix still
  // "exists" — it is the folder itself, under the name it has now. The same
  // test preflight and the executor use, so what could be done can be undone.
  if (fs.existsSync(undoTo) && !sameEntry(undoFrom, undoTo)) {
    return { entry, ok: false, reason: 'original location is occupied' }
  }
  return { entry, ok: true, undoFrom, undoTo }
}

// The moves that were one operation. A file item moved its video and
// everything named after it under one `group`; a folder move stands alone, and
// so does anything recorded before groups existed.
function intoGroups(moves) {
  const groups = new Map()
  for (const e of moves) {
    const key = e.group ?? `solo:${e.from}`
    groups.set(key, [...(groups.get(key) ?? []), e])
  }
  return [...groups.entries()].map(([key, entries]) => ({
    entries,
    // The video, not one of its subtitles: it is the item, and it is what the
    // scan and the history screen name.
    primary: entries.find(e => e.from === key) ?? entries[0],
  }))
}

// Build an undo plan for a batch, one result per operation. A group is
// reversible only if every file in it is: putting a film back without its
// subtitles is the same damage undo exists to repair.
function planUndo(libraryPath, batchId) {
  const moves = readLog(libraryPath).filter(e => e.batchId === batchId && e.status === 'moved')

  return intoGroups(moves).map(({ entries, primary }) => {
    const files = entries.map(e => checkOne(e, libraryPath))
    const blocked = files.find(f => !f.ok)
    if (blocked) {
      return { entry: primary, ok: false, reason: blocked.reason, files }
    }
    const head = files.find(f => f.entry === primary) ?? files[0]
    return { entry: primary, ok: true, undoFrom: head.undoFrom, undoTo: head.undoTo, files }
  })
}

function appendUndoneEntries(libraryPath, results) {
  const timestamp = new Date().toISOString()
  const events = []
  for (const r of results) {
    // Every file in the operation is settled, not just the one the item is
    // named for: a subtitle still reading `moved` would offer to be undone
    // again on its own.
    const files = r.files ?? [{ entry: r.entry, undoFrom: r.undoFrom, undoTo: r.undoTo }]
    for (const f of files) {
      // Settle the original move so it stops counting as reversible, then
      // record the reversal itself under its own batch.
      if (r.ok) {
        events.push({
          event: 'undone',
          batchId: f.entry.batchId,
          from: f.entry.from,
          to: f.entry.to,
          kind: f.entry.kind,
          group: f.entry.group,
          timestamp,
        })
      }
      events.push({
        event: r.ok ? 'undone' : 'failed',
        batchId: `undo-${f.entry.batchId}`,
        from: f.undoFrom ?? f.entry.to,
        to: f.undoTo ?? f.entry.from,
        kind: f.entry.kind,
        group: f.entry.group,
        timestamp,
        reason: r.ok ? undefined : r.reason,
        reverses: f.entry.batchId,
      })
    }
  }
  appendEvents(libraryPath, events)
}

function executeUndo(libraryPath, batchId) {
  const plan = planUndo(libraryPath, batchId)
  const results = plan.map(item => {
    if (!item.ok) return item

    const done = []
    try {
      for (const f of item.files) {
        fs.mkdirSync(path.dirname(f.undoTo), { recursive: true })
        fs.renameSync(f.undoFrom, f.undoTo)
        done.push(f)
      }
    } catch (err) {
      // The operation went back as a whole or not at all. Half-reversing a
      // film's files leaves exactly the mess undo was asked to clear up.
      for (const f of done.reverse()) {
        try { fs.renameSync(f.undoTo, f.undoFrom) } catch { /* best effort */ }
      }
      return { ...item, ok: false, reason: err.message }
    }
    // Filing a loose film created a folder for it. Undoing that has to take
    // the folder with it, or the library keeps an empty one the next scan has
    // to report as holding nothing.
    for (const f of done) pruneEmptyAncestors(path.dirname(f.undoFrom), libraryPath, 2)
    return { ...item, status: 'undone' }
  })
  appendUndoneEntries(libraryPath, results)
  return results
}

module.exports = { listBatches, planUndo, executeUndo }
