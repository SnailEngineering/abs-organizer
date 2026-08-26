const { json, parseJson, nullable } = require('../index')

function row(r) {
  if (!r) return null
  return {
    id: r.id,
    mediaType: r.media_type,
    name: r.name,
    rootPath: r.root_path,
    layout: r.layout,
    options: parseJson(r.options, {}),
    createdAt: r.created_at,
    archivedAt: r.archived_at,
  }
}

const SELECT = 'SELECT id, media_type, name, root_path, layout, options, created_at, archived_at FROM library'

function create(db, { mediaType, name, rootPath, layout = null, options = {} }) {
  const info = db.prepare(`
    INSERT INTO library (media_type, name, root_path, layout, options, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(mediaType, name, rootPath, nullable(layout), json(options) ?? '{}', new Date().toISOString())
  return Number(info.lastInsertRowid)
}

function get(db, id) {
  return row(db.prepare(`${SELECT} WHERE id = ?`).get(id))
}

function byRoot(db, rootPath, mediaType) {
  return row(db.prepare(`${SELECT} WHERE root_path = ? AND media_type = ?`).get(rootPath, mediaType))
}

function list(db, { includeArchived = false } = {}) {
  const where = includeArchived ? '' : ' WHERE archived_at IS NULL'
  return db.prepare(`${SELECT}${where} ORDER BY created_at`).all().map(row)
}

// The audiobook library is identified by its root path, which the user can
// change at any time in settings. Rather than orphan the scan that belongs to
// the old path, look the library up by root and only create one when the root
// is genuinely new.
function ensure(db, { mediaType, name, rootPath, layout = null, options = {} }) {
  const existing = byRoot(db, rootPath, mediaType)
  if (existing) return existing
  return get(db, create(db, { mediaType, name, rootPath, layout, options }))
}

const FIELDS = {
  name: 'name',
  rootPath: 'root_path',
  layout: 'layout',
  mediaType: 'media_type',
  archivedAt: 'archived_at',
}

function update(db, id, patch) {
  const sets = []
  const values = []
  for (const [key, column] of Object.entries(FIELDS)) {
    if (patch[key] === undefined) continue
    sets.push(`${column} = ?`)
    values.push(nullable(patch[key]))
  }
  if (patch.options !== undefined) {
    sets.push('options = ?')
    values.push(json(patch.options) ?? '{}')
  }
  if (sets.length === 0) return get(db, id)
  db.prepare(`UPDATE library SET ${sets.join(', ')} WHERE id = ?`).run(...values, id)
  return get(db, id)
}

function remove(db, id) {
  db.prepare('DELETE FROM library WHERE id = ?').run(id)
}

module.exports = { create, get, byRoot, list, ensure, update, remove }
