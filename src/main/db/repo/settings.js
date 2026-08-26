const { json, parseJson } = require('../index')

// Global key/value settings — the ones that belong to the app rather than to
// any one library (theme, concurrency, migration markers). Per-library
// settings live in `library.options`.

function get(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM app_setting WHERE key = ?').get(key)
  return row ? parseJson(row.value, fallback) : fallback
}

function set(db, key, value) {
  db.prepare(`
    INSERT INTO app_setting (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, json(value) ?? 'null')
}

function has(db, key) {
  return !!db.prepare('SELECT 1 FROM app_setting WHERE key = ?').get(key)
}

function all(db) {
  const out = {}
  for (const row of db.prepare('SELECT key, value FROM app_setting').all()) {
    out[row.key] = parseJson(row.value)
  }
  return out
}

function remove(db, key) {
  db.prepare('DELETE FROM app_setting WHERE key = ?').run(key)
}

module.exports = { get, set, has, all, remove }
