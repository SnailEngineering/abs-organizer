const { DatabaseSync } = require('node:sqlite')
const { migrate } = require('./migrations')
const { transaction } = require('./tx')

// The single place `node:sqlite` is spoken to directly. It is still flagged
// experimental upstream, so if the API shifts — or if it has to be swapped for
// a native module — this file is the blast radius.
//
// Deliberately knows nothing about Electron: it takes a path. That keeps the
// tests able to open a scratch database without stubbing `app.getPath`.

function open(dbPath) {
  const db = new DatabaseSync(dbPath)

  // WAL lets the reads that drive the UI run while a scan is writing.
  db.exec('PRAGMA journal_mode = WAL')
  // ON DELETE CASCADE is load-bearing: dropping a scan drops its items,
  // issues and skipped rows with it.
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  // NORMAL trades an fsync per commit for one per checkpoint. Under WAL the
  // risk is losing the last transactions to a power cut, not corruption, and
  // everything here is re-derivable by rescanning.
  db.exec('PRAGMA synchronous = NORMAL')

  try {
    migrate(db)
  } catch (err) {
    // Refused or failed part-way: let go of the file rather than hold a
    // connection nobody will use.
    db.close()
    throw err
  }
  return db
}

// node:sqlite binds null, numbers, strings and buffers — a JS boolean throws,
// and `undefined` throws rather than binding null. Both arrive constantly from
// optional metadata fields, so every repo goes through these.
const bool = v => (v ? 1 : 0)
const nullable = v => (v === undefined ? null : v)
const json = v => (v == null ? null : JSON.stringify(v))
const parseJson = (v, fallback = null) => {
  if (v == null) return fallback
  try { return JSON.parse(v) } catch { return fallback }
}

module.exports = { open, transaction, bool, nullable, json, parseJson }
