const { transaction } = require('../tx')

// Ordered list. A migration's position is its version: index 0 takes the
// database to user_version 1. Append only — never reorder or edit one that
// has shipped, because an installed database has already run it.
const MIGRATIONS = [
  require('./001-initial'),
]

function version(db) {
  return db.prepare('PRAGMA user_version').get().user_version
}

// Each migration runs in its own transaction together with the version bump,
// so a failure leaves the database on the last version that fully applied
// rather than half-way through the next one.
function migrate(db) {
  const from = version(db)
  // A database a newer build has already moved on. This build does not know
  // what those migrations changed, and writing to it on the old schema's
  // assumptions would quietly damage what the newer build depends on.
  if (from > MIGRATIONS.length) {
    const err = new Error(
      `This database was written by a newer version of Snail Wrangler (schema ${from}; this version knows ${MIGRATIONS.length}). ` +
      'Open it with that version, or update this one.'
    )
    err.code = 'SCHEMA_TOO_NEW'
    throw err
  }
  for (let i = from; i < MIGRATIONS.length; i++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[i])
      // PRAGMA takes no bind parameters; `i` is a loop index, not input.
      db.exec(`PRAGMA user_version = ${i + 1}`)
    })
  }
  return version(db)
}

module.exports = { migrate, version, MIGRATIONS }
