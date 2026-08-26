// `node:sqlite` has no transaction helper of its own, and every write path in
// this app wants the same shape: run some statements, commit them together,
// roll the lot back if anything throws. Nested calls join the outer
// transaction rather than starting a second one, which SQLite would reject.
function transaction(db, fn) {
  if (db.isTransaction) return fn()

  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* the failure that got us here already rolled it back */ }
    throw err
  }
}

module.exports = { transaction }
