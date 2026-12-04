const { nullable } = require('../index')

function row(r) {
  if (!r) return null
  return {
    id: r.id,
    libraryId: r.library_id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    status: r.status,
    discovered: r.discovered,
    analysed: r.analysed,
    apiCalls: r.api_calls,
    apiErrors: r.api_errors,
  }
}

const SELECT = `
  SELECT id, library_id, started_at, finished_at, status, discovered, analysed, api_calls, api_errors
  FROM scan
`

function start(db, libraryId, { startedAt = new Date().toISOString(), status = 'scanning', discovered = 0 } = {}) {
  const info = db.prepare(`
    INSERT INTO scan (library_id, started_at, status, discovered) VALUES (?, ?, ?, ?)
  `).run(libraryId, startedAt, status, discovered)
  return Number(info.lastInsertRowid)
}

function get(db, id) {
  return row(db.prepare(`${SELECT} WHERE id = ?`).get(id))
}

function latest(db, libraryId) {
  return row(db.prepare(`${SELECT} WHERE library_id = ? ORDER BY started_at DESC, id DESC LIMIT 1`).get(libraryId))
}

function listForLibrary(db, libraryId) {
  return db.prepare(`${SELECT} WHERE library_id = ? ORDER BY started_at DESC, id DESC`).all(libraryId).map(row)
}

const FIELDS = {
  status: 'status',
  finishedAt: 'finished_at',
  discovered: 'discovered',
  analysed: 'analysed',
  apiCalls: 'api_calls',
  apiErrors: 'api_errors',
}

function update(db, id, patch) {
  const sets = []
  const values = []
  for (const [key, column] of Object.entries(FIELDS)) {
    if (patch[key] === undefined) continue
    sets.push(`${column} = ?`)
    values.push(nullable(patch[key]))
  }
  if (sets.length === 0) return get(db, id)
  db.prepare(`UPDATE scan SET ${sets.join(', ')} WHERE id = ?`).run(...values, id)
  return get(db, id)
}

function remove(db, id) {
  db.prepare('DELETE FROM scan WHERE id = ?').run(id)
}

// Keep the most recent few and drop the rest, items and all (the foreign keys
// cascade). A scan is a full copy of the library's state, so they are not free
// — but one rescan that turns out worse than what it replaced is exactly when
// having the previous one matters.
function prune(db, libraryId, keep = 3) {
  const info = db.prepare(`
    DELETE FROM scan WHERE library_id = ? AND id NOT IN (
      SELECT id FROM scan WHERE library_id = ? ORDER BY started_at DESC, id DESC LIMIT ?
    )
  `).run(libraryId, libraryId, keep)
  return info.changes
}

function removeForLibrary(db, libraryId) {
  db.prepare('DELETE FROM scan WHERE library_id = ?').run(libraryId)
}

// The skipped list belongs to a scan: it is what the walk deliberately left
// out, and the UI reports it alongside the count of what it found.
function addSkipped(db, scanId, skipped) {
  const insert = db.prepare('INSERT INTO skipped (scan_id, rel_path, reason) VALUES (?, ?, ?)')
  for (const s of skipped) insert.run(scanId, s.relativePath ?? s.relPath, s.reason)
}

function listSkipped(db, scanId) {
  return db.prepare('SELECT rel_path, reason FROM skipped WHERE scan_id = ? ORDER BY rel_path')
    .all(scanId)
    .map(r => ({ relativePath: r.rel_path, reason: r.reason }))
}

// Run once at startup, before anything can be scanning. A scan still marked as
// running then was running in a process that is gone — quit, crashed, or the
// machine slept and never came back — and nothing will ever finish it. Left as
// it is, the review screen shows a lookup progress bar that never moves and a
// "Stop" button with nothing behind it. Marked cancelled, it reads as what it
// is: a scan that stopped partway, whose lookups can be finished.
function settleInterrupted(db, finishedAt = new Date().toISOString()) {
  return db.prepare(`
    UPDATE scan SET status = 'cancelled', finished_at = COALESCE(finished_at, ?)
    WHERE status IN ('scanning', 'enriching')
  `).run(finishedAt).changes
}

module.exports = {
  start, get, latest, listForLibrary, update, remove, removeForLibrary, prune,
  addSkipped, listSkipped, settleInterrupted,
}
