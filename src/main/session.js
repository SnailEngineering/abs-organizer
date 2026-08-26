const path = require('path')
const { extractAsin } = require('./asin')
const settingsRepo = require('./db/repo/settings')
const librariesRepo = require('./db/repo/libraries')
const scansRepo = require('./db/repo/scans')
const itemsRepo = require('./db/repo/items')

// The renderer still asks for "the session": one library, its latest scan, and
// every item in it. That shape is composed here from the tables rather than
// stored as a document, so the database can hold four libraries and a scan
// history while the audiobook UI carries on unchanged.
//
// Phase 2 replaces the whole-library read with paged queries; this module is
// the seam that keeps that change out of the renderer for now.

const DEFAULT_LIBRARY_PATH = '/Volumes/CoyoteLake/Audiobooks'
const DEFAULT_REGION = 'us'
const MEDIA_TYPE = 'audiobooks'
const ACTIVE_LIBRARY = 'active_library_id'

function activeLibrary(db) {
  const id = settingsRepo.get(db, ACTIVE_LIBRARY)
  if (id != null) {
    const library = librariesRepo.get(db, id)
    if (library) return library
  }
  return librariesRepo.list(db)[0] ?? null
}

// Pointing the app at a different root makes that root the library. The
// previous one keeps its row and its scan rather than being overwritten,
// which is the whole reason for a table instead of a single JSON document.
function ensureLibrary(db, rootPath, { region } = {}) {
  const existing = librariesRepo.byRoot(db, rootPath, MEDIA_TYPE)
  const library = existing ?? librariesRepo.ensure(db, {
    mediaType: MEDIA_TYPE,
    name: 'Audiobooks',
    rootPath,
    options: { region: region ?? DEFAULT_REGION },
  })
  if (region !== undefined && existing) {
    librariesRepo.update(db, library.id, { options: { ...library.options, region } })
  }
  settingsRepo.set(db, ACTIVE_LIBRARY, library.id)
  return librariesRepo.get(db, library.id)
}

function readSettings(db) {
  const library = activeLibrary(db)
  return {
    libraryPath: library?.rootPath ?? DEFAULT_LIBRARY_PATH,
    region: library?.options?.region ?? DEFAULT_REGION,
  }
}

function saveSettings(db, { libraryPath, region }) {
  const root = libraryPath || readSettings(db).libraryPath
  return ensureLibrary(db, root, { region: region ?? DEFAULT_REGION })
}

// An item row in the shape the renderer has always been handed. Absolute
// paths and `segments` are derived from the library root rather than stored,
// so remounting the library somewhere else does not invalidate the scan.
function toBook(root, item) {
  const absolute = path.join(root, item.relPath)
  const book = {
    path: absolute,
    relativePath: item.relPath,
    depth: item.depth,
    segments: item.relPath.split(path.sep),
    folderName: item.name,
    asin: extractAsin(item.name),
    classification: item.classification,
    notInAuthorFolder: !!item.extra?.notInAuthorFolder,
    metadata: item.metadata,
    proposedPath: item.proposedRelPath ? path.join(root, item.proposedRelPath) : null,
    proposedRelativePath: item.proposedRelPath,
    confidence: item.confidence,
    changed: item.diff?.changed ?? false,
    diff: item.diff,
    structural: item.structural,
    cosmetic: item.cosmetic,
    issues: item.issues,
    lookupError: item.lookupError,
    pending: item.pending,
    edited: item.edited,
  }
  if (item.extra?.multiDisc) {
    book.multiDisc = true
    book.discCount = item.extra.discCount ?? null
  }
  return book
}

// The reverse: what enrichment and the edit drawer hand back, ready for the
// items repo.
function toRecord(book, { matchScore = 0 } = {}) {
  return {
    relPath: book.relativePath,
    externalId: book.metadata?.asin ?? null,
    metadata: book.metadata ?? null,
    matchScore,
    confidence: book.confidence ?? 0,
    proposedRelPath: book.proposedRelativePath ?? null,
    diff: book.diff ?? null,
    structural: !!book.structural,
    cosmetic: !!book.cosmetic,
    pending: !!book.pending,
    edited: !!book.edited,
    lookupError: book.lookupError ?? null,
    issues: book.issues ?? [],
  }
}

function scanSummary(scan) {
  return {
    cancelled: scan.status === 'cancelled',
    enriching: scan.status === 'enriching',
    analysed: scan.analysed,
    discovered: scan.discovered,
    apiCalls: scan.apiCalls,
    apiErrors: scan.apiErrors,
    completedAt: scan.finishedAt ?? scan.startedAt,
  }
}

function currentScan(db) {
  const library = activeLibrary(db)
  if (!library) return null
  const scan = scansRepo.latest(db, library.id)
  return scan ? { library, scan } : null
}

function readSession(db) {
  const current = currentScan(db)
  if (!current) return null
  const { library, scan } = current
  const root = library.rootPath
  const items = itemsRepo.listForScan(db, scan.id)

  return {
    libraryPath: root,
    scannedAt: scan.startedAt,
    total: items.length,
    books: items.map(item => toBook(root, item)),
    skipped: scansRepo.listSkipped(db, scan.id).map(s => ({
      path: path.join(root, s.relativePath),
      relativePath: s.relativePath,
      reason: s.reason,
    })),
    scan: scanSummary(scan),
    approvedPaths: itemsRepo.listApproved(db, scan.id).map(rel => path.join(root, rel)),
  }
}

// The renderer owns the selection and hands back absolute paths, which is what
// it has always done. Anything outside the library root is dropped rather than
// stored as a relative path that climbs out of it.
function saveApproved(db, absolutePaths) {
  const current = currentScan(db)
  if (!current) return false
  const { library, scan } = current
  const relPaths = (absolutePaths ?? [])
    .map(p => path.relative(library.rootPath, p))
    .filter(rel => rel && !rel.startsWith('..') && !path.isAbsolute(rel))
  itemsRepo.setApproved(db, scan.id, relPaths)
  return true
}

// Discarding a scan drops its items, issues and skipped folders with it — the
// library, its settings and the metadata cache all survive, exactly as
// clearing session.json used to leave settings.json and the cache alone.
function clearSession(db) {
  const library = activeLibrary(db)
  if (!library) return false
  scansRepo.removeForLibrary(db, library.id)
  return true
}

module.exports = {
  activeLibrary, ensureLibrary, readSettings, saveSettings,
  readSession, saveApproved, clearSession, currentScan,
  toBook, toRecord, scanSummary,
  DEFAULT_LIBRARY_PATH, DEFAULT_REGION, MEDIA_TYPE, ACTIVE_LIBRARY,
}
