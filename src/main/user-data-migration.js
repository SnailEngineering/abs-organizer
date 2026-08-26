const fs = require('fs')
const path = require('path')
const { writeFileAtomic } = require('./atomic')

// Renaming the app renames its userData directory with it: Electron derives
// that path from `name` in development and from `productName` once packaged.
// So `abs-organizer` → `snail-wrangler` orphans the only copy of a cache that
// took thousands of API calls to build, plus a scan that takes a quarter of an
// hour to rebuild. On the first launch under the new name we look for the old
// directory and copy what matters across.
//
// Copy, never move. The old directory is left exactly as it was, so a user who
// reinstalls the previous version still finds their data where it belongs, and
// a half-finished migration can never be the only remaining copy.

const LEGACY_DIR_NAMES = ['abs-organizer', 'ABS Organizer']
const MIGRATED_FILES = ['settings.json', 'session.json', 'metadata-cache.json']
const MARKER = 'userdata-migration.json'
const MARKER_VERSION = 1

// Phase 1 replaces this file marker with an `app_setting` row written in the
// same transaction as the import. Until the database exists, the presence of a
// database is itself a signal that this migration belongs to a past life.
const DB_FILE = 'snail-wrangler.db'

function newestMtime(dir, files) {
  let newest = 0
  for (const name of files) {
    try {
      const { mtimeMs } = fs.statSync(path.join(dir, name))
      if (mtimeMs > newest) newest = mtimeMs
    } catch { /* not present in this candidate */ }
  }
  return newest
}

// A packaged install and a development one keep separate directories, so both
// old names can exist side by side. The one whose files were touched most
// recently is the one the user was actually using.
function findLegacyDir(userDataDir, legacyNames, files) {
  const parent = path.dirname(userDataDir)
  let best = null
  for (const name of legacyNames) {
    const dir = path.join(parent, name)
    if (path.resolve(dir) === path.resolve(userDataDir)) continue
    const mtime = newestMtime(dir, files)
    if (mtime === 0) continue
    if (!best || mtime > best.mtime) best = { dir, mtime }
  }
  return best?.dir ?? null
}

function alreadyMigrated(userDataDir) {
  return fs.existsSync(path.join(userDataDir, MARKER)) || fs.existsSync(path.join(userDataDir, DB_FILE))
}

// Returns a report rather than throwing: a failed migration is a bad day, not
// a reason to refuse to start. When a copy fails the marker is withheld, so
// the next launch tries again — the copies themselves are exclusive, so files
// that did make it across are never overwritten by the retry.
function migrateLegacyUserData(userDataDir, { legacyNames = LEGACY_DIR_NAMES, files = MIGRATED_FILES } = {}) {
  if (alreadyMigrated(userDataDir)) return { ran: false, reason: 'already-migrated' }

  const source = findLegacyDir(userDataDir, legacyNames, files)
  const copied = []
  const failed = []

  if (source) {
    fs.mkdirSync(userDataDir, { recursive: true })
    for (const name of files) {
      const from = path.join(source, name)
      const to = path.join(userDataDir, name)
      try {
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
        copied.push(name)
      } catch (err) {
        // ENOENT: the old install never wrote this one. EEXIST: the new
        // directory already has its own, which always wins.
        if (err.code !== 'ENOENT' && err.code !== 'EEXIST') failed.push({ name, error: err.message })
      }
    }
  }

  if (failed.length) return { ran: true, source, copied, failed, marked: false }

  // Recorded even when there was nothing to find, so the lookup happens once
  // rather than on every launch for the rest of the app's life.
  try {
    fs.mkdirSync(userDataDir, { recursive: true })
    writeFileAtomic(path.join(userDataDir, MARKER), JSON.stringify({
      version: MARKER_VERSION,
      migratedAt: new Date().toISOString(),
      source,
      copied,
    }, null, 2))
  } catch (err) {
    return { ran: true, source, copied, failed: [{ name: MARKER, error: err.message }], marked: false }
  }

  return { ran: true, source, copied, failed, marked: true }
}

module.exports = { migrateLegacyUserData, LEGACY_DIR_NAMES, MIGRATED_FILES, MARKER }
