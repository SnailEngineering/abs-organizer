const path = require('path')
const { extractAsin } = require('./asin')
const settingsRepo = require('./db/repo/settings')
const librariesRepo = require('./db/repo/libraries')
const scansRepo = require('./db/repo/scans')
const itemsRepo = require('./db/repo/items')

// Library and scan state, and the translation between a database row and the
// object shape the renderer works in.
//
// Settings are split in two. Global settings — theme, concurrency — belong to
// the app and live in `app_setting`. Everything else is a property of one
// library: its root, its region, later its provider credentials and layout
// template. Those live in `library.options`, so a second library cannot
// inherit or clobber the first one's.

const DEFAULT_LIBRARY_PATH = '/Volumes/CoyoteLake/Audiobooks'
const DEFAULT_REGION = 'us'
const MEDIA_TYPE = 'audiobooks'
const ACTIVE_LIBRARY = 'active_library_id'

const GLOBAL_DEFAULTS = {
  theme: 'system',
  concurrency: 1,
}

function globalSettings(db) {
  const out = { ...GLOBAL_DEFAULTS }
  for (const key of Object.keys(GLOBAL_DEFAULTS)) {
    if (settingsRepo.has(db, key)) out[key] = settingsRepo.get(db, key)
  }
  return out
}

function saveGlobalSettings(db, patch = {}) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in GLOBAL_DEFAULTS)) continue
    settingsRepo.set(db, key, value)
  }
  return globalSettings(db)
}

// --- libraries -----------------------------------------------------------

function describeLibrary(library) {
  if (!library) return null
  return {
    id: library.id,
    mediaType: library.mediaType,
    name: library.name,
    rootPath: library.rootPath,
    layout: library.layout,
    options: { region: DEFAULT_REGION, ...library.options },
  }
}

function activeLibrary(db) {
  const id = settingsRepo.get(db, ACTIVE_LIBRARY)
  if (id != null) {
    const library = librariesRepo.get(db, id)
    if (library) return describeLibrary(library)
  }
  return describeLibrary(librariesRepo.list(db)[0] ?? null)
}

function setActive(db, libraryId) {
  settingsRepo.set(db, ACTIVE_LIBRARY, libraryId)
}

// Pointing the app at a different root makes that root the library. The
// previous one keeps its row, its options and its scans rather than being
// overwritten — the whole reason for a table instead of one JSON document.
function ensureLibrary(db, rootPath, { mediaType = MEDIA_TYPE, name, options } = {}) {
  const existing = librariesRepo.byRoot(db, rootPath, mediaType)
  const library = existing ?? librariesRepo.ensure(db, {
    mediaType,
    name: name ?? 'Audiobooks',
    rootPath,
    options: { region: DEFAULT_REGION, ...options },
  })
  if (existing && options) {
    librariesRepo.update(db, library.id, { options: { ...library.options, ...options } })
  }
  setActive(db, library.id)
  return describeLibrary(librariesRepo.get(db, library.id))
}

function updateLibrary(db, libraryId, patch = {}) {
  const library = librariesRepo.get(db, libraryId)
  if (!library) return null
  const next = { ...patch }
  if (patch.options) next.options = { ...library.options, ...patch.options }
  return describeLibrary(librariesRepo.update(db, libraryId, next))
}

function listLibraries(db) {
  return librariesRepo.list(db).map(describeLibrary)
}

function libraryOr(db, libraryId) {
  if (libraryId == null) return activeLibrary(db)
  return describeLibrary(librariesRepo.get(db, libraryId))
}

// --- scans ---------------------------------------------------------------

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

function currentScan(db, libraryId) {
  const library = libraryOr(db, libraryId)
  if (!library) return null
  const scan = scansRepo.latest(db, library.id)
  return scan ? { library, scan } : null
}

// Everything about the current scan *except* its items — those are asked for a
// page at a time. This used to hand over the whole library on every call,
// which is what made an eighteen-thousand-item library impossible.
function describeScan(db, libraryId) {
  const current = currentScan(db, libraryId)
  if (!current) return null
  const { library, scan } = current
  const root = library.rootPath

  return {
    libraryId: library.id,
    scanId: scan.id,
    libraryPath: root,
    scannedAt: scan.startedAt,
    total: itemsRepo.countForScan(db, scan.id),
    approved: itemsRepo.approvedCount(db, scan.id),
    skipped: scansRepo.listSkipped(db, scan.id).map(s => ({
      path: path.join(root, s.relativePath),
      relativePath: s.relativePath,
      reason: s.reason,
    })),
    scan: scanSummary(scan),
  }
}

// Discarding a scan drops its items, issues and skipped folders with it — the
// library, its settings and the metadata cache all survive, exactly as
// clearing session.json used to leave settings.json and the cache alone.
function clearScans(db, libraryId) {
  const library = libraryOr(db, libraryId)
  if (!library) return false
  scansRepo.removeForLibrary(db, library.id)
  return true
}

// --- item ↔ book ---------------------------------------------------------

// An item row in the shape the renderer works in. Absolute paths and
// `segments` are derived from the library root rather than stored, so
// remounting the library somewhere else does not invalidate the scan.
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
    approved: item.approved,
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

// A relative path the caller can be trusted with: anything that climbs out of
// the library root is refused rather than quietly resolved.
function relativeWithin(root, absolute) {
  const rel = path.relative(root, absolute)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
  return rel
}

module.exports = {
  globalSettings, saveGlobalSettings,
  activeLibrary, setActive, ensureLibrary, updateLibrary, listLibraries, libraryOr,
  currentScan, describeScan, clearScans, scanSummary,
  toBook, toRecord, relativeWithin,
  DEFAULT_LIBRARY_PATH, DEFAULT_REGION, MEDIA_TYPE, ACTIVE_LIBRARY,
}
