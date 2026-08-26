const { transaction, bool, nullable, json, parseJson } = require('../index')

// One row per thing the scanner found. Everything here is relative to the
// library root — see migration 001.

const SELECT = `
  SELECT id, library_id, scan_id, parent_item_id, kind, rel_path, name, depth,
         classification, external_id, metadata, extra, match_score, confidence,
         proposed_rel_path, diff, structural, cosmetic, pending, approved, edited, lookup_error
  FROM item
`

function row(r, issues = []) {
  if (!r) return null
  return {
    id: r.id,
    libraryId: r.library_id,
    scanId: r.scan_id,
    parentItemId: r.parent_item_id,
    kind: r.kind,
    relPath: r.rel_path,
    name: r.name,
    depth: r.depth,
    classification: r.classification,
    externalId: r.external_id,
    metadata: parseJson(r.metadata),
    extra: parseJson(r.extra, {}),
    matchScore: r.match_score,
    confidence: r.confidence,
    proposedRelPath: r.proposed_rel_path,
    diff: parseJson(r.diff),
    structural: !!r.structural,
    cosmetic: !!r.cosmetic,
    pending: !!r.pending,
    approved: !!r.approved,
    edited: !!r.edited,
    lookupError: r.lookup_error,
    issues,
  }
}

function insertIssues(db, itemId, issues) {
  if (!issues?.length) return
  const stmt = db.prepare(`
    INSERT INTO issue (item_id, code, severity, label, ordinal) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(item_id, code) DO UPDATE SET severity = excluded.severity, label = excluded.label
  `)
  issues.forEach((issue, i) => stmt.run(itemId, issue.code, issue.severity, issue.label, i))
}

// The whole discovered set, written as one transaction. A scan that dies
// half-way leaves no half-scan behind.
function insertMany(db, { libraryId, scanId, items }) {
  return transaction(db, () => {
    const insert = db.prepare(`
      INSERT INTO item (
        library_id, scan_id, parent_item_id, kind, rel_path, name, depth,
        classification, external_id, metadata, extra, match_score, confidence,
        proposed_rel_path, diff, structural, cosmetic, pending, approved, edited, lookup_error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const ids = []
    for (const item of items) {
      const info = insert.run(
        libraryId, scanId, nullable(item.parentItemId), item.kind ?? 'folder',
        item.relPath, item.name, item.depth,
        nullable(item.classification), nullable(item.externalId),
        json(item.metadata), json(item.extra) ?? '{}',
        item.matchScore ?? 0, item.confidence ?? 0,
        nullable(item.proposedRelPath), json(item.diff),
        bool(item.structural), bool(item.cosmetic),
        bool(item.pending ?? true), bool(item.approved), bool(item.edited),
        nullable(item.lookupError)
      )
      const id = Number(info.lastInsertRowid)
      insertIssues(db, id, item.issues)
      ids.push(id)
    }
    return ids
  })
}

// The write path enrichment uses. One prepared statement reused across the
// batch, one transaction around the lot.
//
// This replaces the flush timer, the pendingWrites map and the tuned
// FLUSH_INTERVAL_MS / FLUSH_MAX_PENDING constants that used to live in ipc.js.
// All of that existed because persisting one book meant rewriting a
// multi-megabyte JSON file holding all of them; an indexed UPDATE does not
// care how many other rows there are.
function enrichMany(db, scanId, records) {
  if (!records.length) return 0
  return transaction(db, () => {
    const update = db.prepare(`
      UPDATE item SET
        external_id = ?, metadata = ?, match_score = ?, confidence = ?,
        proposed_rel_path = ?, diff = ?, structural = ?, cosmetic = ?,
        pending = ?, edited = ?, lookup_error = ?
      WHERE scan_id = ? AND rel_path = ?
    `)
    const findId = db.prepare('SELECT id FROM item WHERE scan_id = ? AND rel_path = ?')
    const clearIssues = db.prepare('DELETE FROM issue WHERE item_id = ?')

    let written = 0
    for (const r of records) {
      update.run(
        nullable(r.externalId), json(r.metadata), r.matchScore ?? 0, r.confidence ?? 0,
        nullable(r.proposedRelPath), json(r.diff),
        bool(r.structural), bool(r.cosmetic),
        bool(r.pending), bool(r.edited), nullable(r.lookupError),
        scanId, r.relPath
      )
      const found = findId.get(scanId, r.relPath)
      if (!found) continue
      clearIssues.run(found.id)
      insertIssues(db, found.id, r.issues)
      written++
    }
    return written
  })
}

function issuesFor(db, itemIds) {
  const byItem = new Map()
  if (itemIds.length === 0) return byItem
  const rows = db.prepare(`
    SELECT item_id, code, severity, label FROM issue
    WHERE item_id IN (${itemIds.map(() => '?').join(',')})
    ORDER BY item_id, ordinal
  `).all(...itemIds)
  for (const r of rows) {
    if (!byItem.has(r.item_id)) byItem.set(r.item_id, [])
    byItem.get(r.item_id).push({ code: r.code, severity: r.severity, label: r.label })
  }
  return byItem
}

function listForScan(db, scanId) {
  const rows = db.prepare(`${SELECT} WHERE scan_id = ? ORDER BY rel_path`).all(scanId)
  const issues = issuesFor(db, rows.map(r => r.id))
  return rows.map(r => row(r, issues.get(r.id) ?? []))
}

function getByRelPath(db, scanId, relPath) {
  const r = db.prepare(`${SELECT} WHERE scan_id = ? AND rel_path = ?`).get(scanId, relPath)
  if (!r) return null
  return row(r, issuesFor(db, [r.id]).get(r.id) ?? [])
}

function listApproved(db, scanId) {
  return db.prepare('SELECT rel_path FROM item WHERE scan_id = ? AND approved = 1 ORDER BY rel_path')
    .all(scanId).map(r => r.rel_path)
}

// Approval is a set, not a stream of individual toggles: the renderer owns the
// selection and hands back the whole thing, exactly as it did when this was a
// JSON array.
function setApproved(db, scanId, relPaths) {
  return transaction(db, () => {
    db.prepare('UPDATE item SET approved = 0 WHERE scan_id = ? AND approved = 1').run(scanId)
    const approve = db.prepare('UPDATE item SET approved = 1 WHERE scan_id = ? AND rel_path = ?')
    for (const relPath of relPaths ?? []) approve.run(scanId, relPath)
  })
}

// A hand edit from the drawer: an explicit instruction, so it is stored on the
// item and marked, never folded back into the shared metadata cache.
function applyEdit(db, scanId, relPath, patch) {
  return transaction(db, () => {
    db.prepare(`
      UPDATE item SET
        external_id = ?, metadata = ?, confidence = ?, proposed_rel_path = ?,
        diff = ?, structural = ?, cosmetic = ?, edited = 1, pending = 0
      WHERE scan_id = ? AND rel_path = ?
    `).run(
      nullable(patch.externalId), json(patch.metadata), patch.confidence ?? 0,
      nullable(patch.proposedRelPath), json(patch.diff),
      bool(patch.structural), bool(patch.cosmetic),
      scanId, relPath
    )
    return getByRelPath(db, scanId, relPath)
  })
}

// After a folder actually moves on disk the item follows it: new path, no
// proposal, and whatever was wrong with its old location no longer applies.
// `issues` lets the caller say what replaces them — an undo puts the book back
// where it started, so its problems come back with it.
function relocate(db, scanId, fromRel, toRel, { name, issues = [] } = {}) {
  return transaction(db, () => {
    const found = db.prepare('SELECT id FROM item WHERE scan_id = ? AND rel_path = ?').get(scanId, fromRel)
    if (!found) return null
    // external_id is deliberately untouched: moving a folder changes where the
    // book is, not which book it is.
    db.prepare(`
      UPDATE item SET
        rel_path = ?, name = ?, depth = ?,
        proposed_rel_path = NULL, diff = NULL, structural = 0, cosmetic = 0, approved = 0
      WHERE id = ?
    `).run(toRel, name, toRel.split(/[/\\]/).length - 1, found.id)
    db.prepare('DELETE FROM issue WHERE item_id = ?').run(found.id)
    insertIssues(db, found.id, issues)
    return found.id
  })
}

function countForScan(db, scanId) {
  return db.prepare('SELECT count(*) AS n FROM item WHERE scan_id = ?').get(scanId).n
}

module.exports = {
  insertMany, enrichMany, listForScan, getByRelPath, listApproved,
  setApproved, applyEdit, relocate, countForScan,
}
