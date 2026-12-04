const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { open, transaction } = require('../src/main/db')
const { MIGRATIONS, version } = require('../src/main/db/migrations')

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-db-'))
  return path.join(dir, 'snail-wrangler.db')
}

test('db: migrations bring an empty file up to the current version', () => {
  const db = open(tempDb())
  assert.equal(version(db), MIGRATIONS.length)

  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all().map(r => r.name)
  assert.deepEqual(tables, [
    'app_setting', 'issue', 'item', 'library', 'metadata_cache',
    'move', 'move_batch', 'scan', 'skipped',
  ])
  db.close()
})

test('db: reopening an existing database applies nothing and changes nothing', () => {
  const file = tempDb()
  const first = open(file)
  first.prepare("INSERT INTO app_setting (key, value) VALUES ('a', '1')").run()
  first.close()

  const second = open(file)
  assert.equal(version(second), MIGRATIONS.length)
  assert.equal(second.prepare("SELECT value FROM app_setting WHERE key = 'a'").get().value, '1')
  second.close()
})

test('db: the pragmas that matter are actually set', () => {
  const db = open(tempDb())
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
  assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000)
  db.close()
})

test('db: a foreign key violation is refused rather than orphaning a row', () => {
  const db = open(tempDb())
  assert.throws(
    () => db.prepare('INSERT INTO scan (library_id, started_at, status) VALUES (999, ?, ?)')
      .run(new Date().toISOString(), 'done'),
    /FOREIGN KEY/i
  )
  db.close()
})

test('db: deleting a scan takes its items and issues with it', () => {
  const db = open(tempDb())
  db.prepare("INSERT INTO library (id, media_type, name, root_path, created_at) VALUES (1, 'audiobooks', 'L', '/l', ?)")
    .run(new Date().toISOString())
  db.prepare("INSERT INTO scan (id, library_id, started_at, status) VALUES (1, 1, ?, 'done')")
    .run(new Date().toISOString())
  db.prepare("INSERT INTO item (id, library_id, scan_id, kind, rel_path, name, depth) VALUES (1, 1, 1, 'folder', 'a/b', 'b', 1)").run()
  db.prepare("INSERT INTO issue (item_id, code, severity, label) VALUES (1, 'x', 'info', 'X')").run()

  db.prepare('DELETE FROM scan WHERE id = 1').run()

  assert.equal(db.prepare('SELECT count(*) AS n FROM item').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM issue').get().n, 0)
  db.close()
})

test('db: a transaction that throws leaves nothing behind', () => {
  const db = open(tempDb())
  assert.throws(() => transaction(db, () => {
    db.prepare("INSERT INTO app_setting (key, value) VALUES ('a', '1')").run()
    throw new Error('nope')
  }), /nope/)

  assert.equal(db.prepare('SELECT count(*) AS n FROM app_setting').get().n, 0)
  assert.equal(db.isTransaction, false, 'the failed transaction is not still open')
  db.close()
})

test('db: a nested transaction joins the outer one instead of failing', () => {
  const db = open(tempDb())
  transaction(db, () => {
    db.prepare("INSERT INTO app_setting (key, value) VALUES ('outer', '1')").run()
    transaction(db, () => {
      db.prepare("INSERT INTO app_setting (key, value) VALUES ('inner', '1')").run()
    })
  })
  assert.equal(db.prepare('SELECT count(*) AS n FROM app_setting').get().n, 2)
  db.close()
})

test('db: a database a newer build has migrated is refused, not written to', () => {
  const file = tempDb()
  const db = open(file)
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`)
  db.close()

  assert.throws(() => open(file), err => err.code === 'SCHEMA_TOO_NEW' && /newer version/.test(err.message))
})
