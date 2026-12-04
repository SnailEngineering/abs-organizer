const { transaction, bool, nullable, json, parseJson } = require('../index')
const { whereFor, searchText, likePattern, anyIssue, ALL } = require('../../filters')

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
    const revoke = db.prepare('UPDATE item SET approved = 0 WHERE scan_id = ? AND rel_path = ?')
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
      // An approval carried from the last scan, for a proposal that has
      // since changed: see carryApprovals.
      if (r.approved === false) revoke.run(scanId, r.relPath)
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

// --- Filtering, counting and paging -------------------------------------
//
// All three share one definition per filter, so a tab's count can never
// disagree with the list clicking it produces. The definitions belong to the
// media type and are handed in — this file knows the `item` table, not what
// `missing_asin` means. See src/main/filters.js.

function conditions({ filter = 'all', query = '', filters = [ALL], searchFields } = {}) {
  const clauses = [`(${whereFor(filters, filter)})`]
  const params = []
  const q = String(query ?? '').trim()
  if (q) {
    clauses.push(`${searchText(searchFields)} LIKE ? ESCAPE '\\'`)
    params.push(likePattern(q))
  }
  return { sql: clauses.join(' AND '), params }
}

// One row: the count for every filter tab. Deliberately ignores the search
// box, which is how the counts have always read — they say what the library
// holds, not what the current search happens to show.
function counts(db, scanId, filters = [ALL]) {
  const columns = filters.map(f => `SUM(CASE WHEN (${f.where}) THEN 1 ELSE 0 END) AS "${f.id}"`)
  const row = db.prepare(`SELECT ${columns.join(', ')} FROM item WHERE scan_id = ?`).get(scanId)
  const out = {}
  for (const f of filters) out[f.id] = row?.[f.id] ?? 0
  return out
}

// The visible slice, plus how many there are in total so the list can say
// "showing 60 of 812" and the keyboard can jump to the end.
function page(db, scanId, { filter = 'all', query = '', filters, searchFields, limit = 60, offset = 0 } = {}) {
  const { sql, params } = conditions({ filter, query, filters, searchFields })
  const total = db.prepare(`SELECT count(*) AS n FROM item WHERE scan_id = ? AND ${sql}`)
    .get(scanId, ...params).n

  const rows = db.prepare(`
    ${SELECT} WHERE scan_id = ? AND ${sql} ORDER BY rel_path LIMIT ? OFFSET ?
  `).all(scanId, ...params, limit, offset)

  const issues = issuesFor(db, rows.map(r => r.id))
  return { items: rows.map(r => row(r, issues.get(r.id) ?? [])), total, offset }
}

// An item is offerable when it would actually move somewhere and is not a
// duplicate copy the user has stood down. `exclude` carries those stood-down
// copies; there is no column for them because the choice lives in the UI.
const FIXABLE = `COALESCE(json_extract(item.diff, '$.changed'), 0) = 1 AND item.proposed_rel_path IS NOT NULL`

// Some items are approvable one at a time but must never be swept up by a bulk
// action: a television special, or a file holding two episodes that cannot be
// renamed to one episode's name without losing the other. Which those are is
// the media type's answer, given as issue codes.
function bulkable(neverBulk) {
  return neverBulk?.length ? `NOT ${anyIssue(neverBulk)}` : '1'
}

// A fix is "safe" when the book was identified by an exact Audible ID
// round-trip or a near-certain title match, and the move is structural — a
// title rename is a matter of taste even when the identification is certain.
const SAFE_CONFIDENCE = 0.9
const SAFE = `${FIXABLE} AND item.structural = 1 AND item.confidence >= ${SAFE_CONFIDENCE}`

function excludeClause(exclude) {
  if (!exclude?.length) return { sql: '', params: [] }
  return {
    sql: ` AND item.rel_path NOT IN (${exclude.map(() => '?').join(', ')})`,
    params: exclude,
  }
}

// What the bulk buttons need to label themselves.
function actionCounts(db, scanId, { filter = 'all', query = '', filters, searchFields, exclude = [], neverBulk } = {}) {
  const { sql, params } = conditions({ filter, query, filters, searchFields })
  const ex = excludeClause(exclude)
  // Counted the way the buttons would actually select, so "Select safe fixes
  // (5)" never turns out to mean three.
  const bulk = bulkable(neverBulk)
  const row = db.prepare(`
    SELECT
      SUM(CASE WHEN ${FIXABLE} AND ${bulk} THEN 1 ELSE 0 END) AS fixable,
      SUM(CASE WHEN ${SAFE} AND ${bulk} THEN 1 ELSE 0 END) AS safe,
      SUM(CASE WHEN ${SAFE} AND ${bulk} AND item.approved = 0 THEN 1 ELSE 0 END) AS unselectedSafe
    FROM item WHERE scan_id = ? AND ${sql}${ex.sql}
  `).get(scanId, ...params, ...ex.params)
  return {
    fixable: row?.fixable ?? 0,
    safe: row?.safe ?? 0,
    unselectedSafe: row?.unselectedSafe ?? 0,
  }
}

// Bulk selection, done in SQL rather than by shipping the whole filtered list
// to the renderer and back. `mode` mirrors the three buttons: approve
// everything offerable, approve only the near-certain structural fixes, or
// clear the selection for what is on screen.
const MODES = { fixable: FIXABLE, safe: SAFE }

function approveMatching(db, scanId, { filter = 'all', query = '', filters, searchFields, exclude = [], mode = 'fixable', neverBulk } = {}) {
  const { sql, params } = conditions({ filter, query, filters, searchFields })
  const ex = excludeClause(exclude)

  if (mode === 'clear') {
    const info = db.prepare(`
      UPDATE item SET approved = 0
      WHERE scan_id = ? AND approved = 1 AND rel_path IN (
        SELECT rel_path FROM item WHERE scan_id = ? AND ${sql}
      )
    `).run(scanId, scanId, ...params)
    return info.changes
  }

  const predicate = MODES[mode] ?? FIXABLE
  const info = db.prepare(`
    UPDATE item SET approved = 1
    WHERE scan_id = ? AND approved = 0 AND rel_path IN (
      SELECT rel_path FROM item
      WHERE scan_id = ? AND ${sql}${ex.sql} AND ${predicate} AND ${bulkable(neverBulk)}
    )
  `).run(scanId, scanId, ...params, ...ex.params)
  return info.changes
}

function setApprovedOne(db, scanId, relPath, approved) {
  db.prepare('UPDATE item SET approved = ? WHERE scan_id = ? AND rel_path = ?')
    .run(bool(approved), scanId, relPath)
}

function approvedCount(db, scanId) {
  return db.prepare('SELECT count(*) AS n FROM item WHERE scan_id = ? AND approved = 1').get(scanId).n
}

function listApprovedItems(db, scanId) {
  const rows = db.prepare(`${SELECT} WHERE scan_id = ? AND approved = 1 ORDER BY rel_path`).all(scanId)
  const issues = issuesFor(db, rows.map(r => r.id))
  return rows.map(r => row(r, issues.get(r.id) ?? []))
}

// Duplicate grouping is scan-wide by nature — the second copy of a book is
// rarely on the same page as the first — so it reads the whole scan, but only
// the handful of columns the grouping needs, and only in the main process.
function listForGrouping(db, scanId) {
  return db.prepare(`
    SELECT rel_path, name, external_id, metadata, diff, pending
    FROM item WHERE scan_id = ? AND pending = 0 ORDER BY rel_path
  `).all(scanId).map(r => ({
    relPath: r.rel_path,
    name: r.name,
    externalId: r.external_id,
    metadata: parseJson(r.metadata),
    diff: parseJson(r.diff),
    pending: !!r.pending,
  }))
}

// A few identified items spread across a scan, for previewing a layout
// against real data rather than an invented example.
//
// Spread, not the first few alphabetically: four consecutive folders are
// usually four books by one author, which shows a pattern's series handling
// not at all. One indexed row per sample, so this stays cheap on a library
// with eighteen thousand items in it.
function spread(db, scanId, limit = 4) {
  const total = db.prepare(
    'SELECT COUNT(*) AS n FROM item WHERE scan_id = ? AND metadata IS NOT NULL'
  ).get(scanId)?.n ?? 0
  if (total === 0) return []

  const take = Math.min(limit, total)
  const one = db.prepare(
    `${SELECT} WHERE scan_id = ? AND metadata IS NOT NULL ORDER BY rel_path LIMIT 1 OFFSET ?`
  )
  const out = []
  for (let i = 0; i < take; i++) {
    const r = one.get(scanId, Math.floor((i * total) / take))
    if (r) out.push(row(r, []))
  }
  return out
}

// A rescan re-discovers the same folders, and losing the selection every time
// made reviewing a large library in more than one sitting impossible. Carried
// approvals are matched on rel_path — but what was approved is a proposal, not
// a path, and the new scan's proposals do not exist yet when this runs. So the
// caller keeps `approvedProposals` from the old scan, and as each new proposal
// is written it revokes the approval of any that differs from the one the
// user saw (`approved: false` on the record handed to enrichMany). Losing an
// approval costs a click; keeping one for a proposal nobody looked at moves a
// folder somewhere nobody chose.
function approvedProposals(db, scanId) {
  const rows = db.prepare('SELECT rel_path, proposed_rel_path FROM item WHERE scan_id = ? AND approved = 1')
    .all(scanId)
  return new Map(rows.map(r => [r.rel_path, r.proposed_rel_path ?? null]))
}

function carryApprovals(db, fromScanId, toScanId) {
  const info = db.prepare(`
    UPDATE item SET approved = 1
    WHERE scan_id = ? AND rel_path IN (
      SELECT rel_path FROM item WHERE scan_id = ? AND approved = 1
    )
  `).run(toScanId, fromScanId)
  return info.changes
}

module.exports = {
  insertMany, enrichMany, listForScan, getByRelPath, listApproved,
  setApproved, applyEdit, relocate, countForScan,
  counts, page, actionCounts, approveMatching, setApprovedOne,
  approvedCount, listApprovedItems, listForGrouping, spread, carryApprovals, approvedProposals,
  SAFE_CONFIDENCE,
}
