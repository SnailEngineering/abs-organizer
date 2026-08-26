const { transaction, nullable } = require('../index')

// A mirror of `moves.log`, which stays the authoritative record.
//
// The log lives next to the library, so it survives losing this database, or
// the app entirely — that is the whole point of it, and undo reads it directly.
// What the log cannot do is answer "how many batches has this library had, and
// when" across four libraries without parsing four files, which is what the
// History screen will want. So the events are mirrored here as they are
// written, and paths are stored relative to the library root like everything
// else.

function batchExists(db, batchId) {
  return !!db.prepare('SELECT 1 FROM move_batch WHERE id = ?').get(batchId)
}

function recordBatch(db, { batchId, libraryId = null, createdAt = new Date().toISOString(), reverses = null }) {
  db.prepare(`
    INSERT INTO move_batch (id, library_id, created_at, reverses) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).run(batchId, nullable(libraryId), createdAt, nullable(reverses))
  return batchId
}

// Announced before the batch runs, exactly as the log does, so a crash
// mid-batch still leaves a record of what was attempted.
function plan(db, { batchId, libraryId = null, reverses = null, moves }) {
  const now = new Date().toISOString()
  return transaction(db, () => {
    recordBatch(db, { batchId, libraryId, createdAt: now, reverses })
    const insert = db.prepare(`
      INSERT INTO move (batch_id, from_rel, to_rel, kind, status, updated_at)
      VALUES (?, ?, ?, ?, 'planned', ?)
    `)
    for (const m of moves) insert.run(batchId, m.fromRel, nullable(m.toRel), m.kind ?? 'folder', now)
  })
}

function settle(db, batchId, results) {
  const now = new Date().toISOString()
  return transaction(db, () => {
    const update = db.prepare(`
      UPDATE move SET status = ?, to_rel = ?, reason = ?, updated_at = ?
      WHERE batch_id = ? AND from_rel = ?
    `)
    const insert = db.prepare(`
      INSERT INTO move (batch_id, from_rel, to_rel, kind, status, reason, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    for (const r of results) {
      const info = update.run(r.status, nullable(r.toRel), nullable(r.reason ?? null), now, batchId, r.fromRel)
      // An undo settles moves that were never planned under its own batch id.
      if (info.changes === 0) {
        insert.run(batchId, r.fromRel, nullable(r.toRel), r.kind ?? 'folder', r.status, nullable(r.reason ?? null), now)
      }
    }
  })
}

function listForBatch(db, batchId) {
  return db.prepare(`
    SELECT from_rel, to_rel, kind, status, reason, updated_at
    FROM move WHERE batch_id = ? ORDER BY id
  `).all(batchId).map(r => ({
    fromRel: r.from_rel, toRel: r.to_rel, kind: r.kind,
    status: r.status, reason: r.reason, updatedAt: r.updated_at,
  }))
}

// One row per batch with its status counts — what the History screen lists,
// without reading a move log per library.
function listBatches(db, libraryId) {
  const batches = db.prepare(`
    SELECT id, created_at, reverses FROM move_batch
    WHERE library_id IS ? ORDER BY created_at DESC
  `).all(nullable(libraryId))

  const counts = db.prepare(`
    SELECT b.id AS batch_id, m.status, count(*) AS n
    FROM move_batch b JOIN move m ON m.batch_id = b.id
    WHERE b.library_id IS ? GROUP BY b.id, m.status
  `).all(nullable(libraryId))

  const byBatch = new Map()
  for (const c of counts) {
    if (!byBatch.has(c.batch_id)) byBatch.set(c.batch_id, {})
    byBatch.get(c.batch_id)[c.status] = c.n
  }

  return batches.map(b => ({
    batchId: b.id,
    createdAt: b.created_at,
    reverses: b.reverses,
    counts: { moved: 0, failed: 0, skipped: 0, planned: 0, undone: 0, ...(byBatch.get(b.id) ?? {}) },
  }))
}

module.exports = { recordBatch, batchExists, plan, settle, listForBatch, listBatches }
