const fs = require('fs')
const path = require('path')
const sqlite = require('node:sqlite')

const { transaction } = require('./index')
const settingsRepo = require('./repo/settings')
const librariesRepo = require('./repo/libraries')
const scansRepo = require('./repo/scans')
const itemsRepo = require('./repo/items')
const cacheRepo = require('./repo/cache')

// One-time import of the three JSON files this database replaces.
//
// Guarded on an explicit marker written *in the same transaction as the rows*,
// not on "the database looks empty". Those come apart: a crash or a quit
// part-way through would otherwise leave an initialised database holding half
// the data and no way to tell, so the next launch would skip the import and
// the other half would be gone. A marker written with the rows means a failed
// import rolls back whole and runs again next launch.
//
// Nothing is deleted. The sources are renamed to `*.migrated` on success, so
// the previous version of the app still has them if it is ever run again.

const MARKER = 'json_import'
const MARKER_VERSION = 1
const SOURCES = ['settings.json', 'session.json', 'metadata-cache.json']
const PROVIDER = 'audnexus'
const MEDIA_TYPE = 'audiobooks'

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function relative(root, absolute) {
  if (!absolute) return null
  const rel = path.relative(root, absolute)
  return rel && !rel.startsWith('..') ? rel : null
}

// A book from session.json becomes an item row. `segments`, `changed` and the
// absolute paths are all derivable from rel_path and the library root, so they
// are not stored again.
function itemFromBook(root, book) {
  const relPath = book.relativePath ?? relative(root, book.path)
  if (!relPath) return null

  const extra = {}
  if (book.notInAuthorFolder) extra.notInAuthorFolder = true
  if (book.multiDisc) { extra.multiDisc = true; extra.discCount = book.discCount ?? null }

  return {
    relPath,
    name: book.folderName ?? path.basename(relPath),
    depth: book.depth ?? relPath.split(path.sep).length - 1,
    kind: 'folder',
    classification: book.classification ?? null,
    externalId: book.metadata?.asin ?? book.asin ?? null,
    metadata: book.metadata ?? null,
    extra,
    matchScore: 0,
    confidence: book.confidence ?? 0,
    proposedRelPath: book.proposedRelativePath ?? relative(root, book.proposedPath),
    diff: book.diff ?? null,
    structural: !!book.structural,
    cosmetic: !!book.cosmetic,
    pending: !!book.pending,
    edited: !!book.edited,
    lookupError: book.lookupError ?? null,
    issues: book.issues ?? [],
  }
}

function importCache(db, cache, counts) {
  for (const [asin, entry] of Object.entries(cache?.byAsin ?? {})) {
    // fetchedAt is carried across verbatim. Re-stamping with the import time
    // would silently reset the ninety-day staleness clock and make records
    // three months old look brand new.
    cacheRepo.set(db, PROVIDER, 'id', asin, entry, { fetchedAt: entry.fetchedAt ?? new Date().toISOString() })
    counts.cacheById++
  }
  for (const [key, entry] of Object.entries(cache?.bySearch ?? {})) {
    cacheRepo.set(db, PROVIDER, 'search', key, entry, { fetchedAt: entry.fetchedAt ?? new Date().toISOString() })
    counts.cacheBySearch++
  }
}

// Every ASIN the session knows about that the cache does not.
//
// Today this recovers nothing: the cache is write-through, so a search-resolved
// hit lands under its ASIN the moment it resolves. It is here for the one state
// a single button can produce — Clear cache leaves session.json holding the
// only copy of those lookups.
function backfillCacheFromSession(db, session, counts) {
  const fetchedAt = session.scannedAt ?? new Date().toISOString()
  for (const book of session.books ?? []) {
    const asin = book.metadata?.asin
    // A hand edit deliberately disagrees with the provider's record. Writing
    // it to the shared cache would overwrite a correct upstream answer for
    // every other book that looks it up.
    if (!asin || book.edited) continue
    if (cacheRepo.get(db, PROVIDER, 'id', asin)) continue
    cacheRepo.set(db, PROVIDER, 'id', asin, { metadata: book.metadata }, { fetchedAt })
    counts.cacheBackfilled++
  }
}

function importSession(db, libraryId, root, session, counts) {
  const scanId = scansRepo.start(db, libraryId, {
    startedAt: session.scannedAt ?? new Date().toISOString(),
    status: session.scan?.cancelled ? 'cancelled' : 'done',
    discovered: session.scan?.discovered ?? session.books?.length ?? 0,
  })
  scansRepo.update(db, scanId, {
    analysed: session.scan?.analysed ?? 0,
    apiCalls: session.scan?.apiCalls ?? 0,
    apiErrors: session.scan?.apiErrors ?? 0,
    finishedAt: session.scan?.completedAt ?? session.scannedAt ?? null,
  })

  const approved = new Set(
    (session.approvedPaths ?? []).map(p => relative(root, p)).filter(Boolean)
  )
  const items = []
  for (const book of session.books ?? []) {
    const item = itemFromBook(root, book)
    if (!item) continue
    item.approved = approved.has(item.relPath)
    if (item.edited) counts.edited++
    if (item.approved) counts.approved++
    items.push(item)
  }
  itemsRepo.insertMany(db, { libraryId, scanId, items })
  counts.items += items.length

  const skipped = (session.skipped ?? [])
    .map(s => ({ relPath: s.relativePath ?? relative(root, s.path), reason: s.reason }))
    .filter(s => s.relPath)
  scansRepo.addSkipped(db, scanId, skipped)
  counts.skipped += skipped.length

  return scanId
}

// The snapshot the plan asks for. On a genuine first launch the database holds
// nothing but an empty schema, so this is a formality — but the import is the
// one operation that writes a user's entire history in a single transaction,
// and a copy taken with SQLite's own backup API is correct under WAL in a way
// that copying the file is not.
async function snapshot(db, dbPath) {
  const dest = `${dbPath}.pre-import`
  try {
    await sqlite.backup(db, dest)
    return dest
  } catch {
    return null
  }
}

async function importLegacyJson(db, { userDataDir, dbPath }) {
  if (settingsRepo.has(db, MARKER)) return { ran: false, reason: 'already-imported' }

  const files = Object.fromEntries(SOURCES.map(name => [name, path.join(userDataDir, name)]))
  const settings = readJson(files['settings.json'])
  const session = readJson(files['session.json'])
  const cache = readJson(files['metadata-cache.json'])

  const present = SOURCES.filter(name => fs.existsSync(files[name]))
  const counts = {
    libraries: 0, items: 0, skipped: 0, approved: 0, edited: 0,
    cacheById: 0, cacheBySearch: 0, cacheBackfilled: 0,
  }

  if (present.length === 0) {
    settingsRepo.set(db, MARKER, { version: MARKER_VERSION, importedAt: new Date().toISOString(), sources: [], counts })
    return { ran: true, imported: [], counts, backup: null }
  }

  const backup = dbPath ? await snapshot(db, dbPath) : null

  const root = settings?.libraryPath ?? session?.libraryPath ?? null
  // A session recorded against a different root is a scan of a different
  // library. It is left on disk under its original name rather than imported
  // against the wrong root or renamed out of the way.
  const sessionMatches = !!session && !!root && session.libraryPath === root
  const imported = []

  transaction(db, () => {
    let libraryId = null
    if (root) {
      const library = librariesRepo.ensure(db, {
        mediaType: MEDIA_TYPE,
        name: 'Audiobooks',
        rootPath: root,
        options: { region: settings?.region ?? 'us' },
      })
      libraryId = library.id
      counts.libraries++
      settingsRepo.set(db, 'active_library_id', libraryId)
      if (settings) imported.push('settings.json')
    }

    if (cache) {
      importCache(db, cache, counts)
      imported.push('metadata-cache.json')
    }

    if (sessionMatches && libraryId) {
      importSession(db, libraryId, root, session, counts)
      backfillCacheFromSession(db, session, counts)
      imported.push('session.json')
    }

    settingsRepo.set(db, MARKER, {
      version: MARKER_VERSION,
      importedAt: new Date().toISOString(),
      sources: imported,
      counts,
    })
  })

  // Only after the transaction commits. A rename before it would leave the
  // sources moved and the rows rolled back.
  const renamed = []
  for (const name of imported) {
    try {
      fs.renameSync(files[name], `${files[name]}.migrated`)
      renamed.push(name)
    } catch { /* the import is committed either way; the name is cosmetic */ }
  }

  return {
    ran: true,
    imported,
    renamed,
    counts,
    backup,
    sessionSkipped: session && !sessionMatches ? 'session belongs to a different library root' : null,
  }
}

module.exports = { importLegacyJson, MARKER, SOURCES }
