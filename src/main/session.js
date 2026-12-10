const path = require('path')
const settingsRepo = require('./db/repo/settings')
const librariesRepo = require('./db/repo/libraries')
const scansRepo = require('./db/repo/scans')
const itemsRepo = require('./db/repo/items')
const cacheRepo = require('./db/repo/cache')
const mediaTypes = require('./media')
const { diffVocabulary, storedDiff } = require('./structure')
const secrets = require('./secrets')

// Library and scan state, and the translation between a database row and the
// object shape the renderer works in.
//
// Settings are split in two. Global settings — the theme — belong to
// the app and live in `app_setting`. Everything else is a property of one
// library: its root, and whatever its media type declares it needs — an Audible
// region, a TMDB key. Those live in `library.options`, so a second library
// cannot inherit or clobber the first one's, and their defaults come from the
// type rather than from a constant here.

// The type `ensureLibrary` assumes when the caller does not say. It exists for
// one caller — the rescan path, which is always rescanning a library that
// already has a type — and not as a statement about what libraries are.
const MEDIA_TYPE = 'audiobooks'
const ACTIVE_LIBRARY = 'active_library_id'

// There was once a `concurrency` setting here too. Nothing ever read it: how
// fast a provider may be asked is the provider client's own rate limiter, set
// from that provider's published policy, not something to offer a user who
// could only get the app blocked by raising it.
const GLOBAL_DEFAULTS = {
  theme: 'system',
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

// The fields a type marks `credential`. These are sealed on the way into the
// database, opened on the way out, and never handed to the renderer.
const credentialIds = mediaType =>
  (mediaTypes.get(mediaType)?.settings ?? []).filter(f => f.credential).map(f => f.id)

function withCredentials(mediaType, options, transform) {
  const out = { ...options }
  for (const id of credentialIds(mediaType)) {
    if (out[id] !== undefined) out[id] = transform(out[id])
  }
  return out
}

const sealOptions = (mediaType, options) => withCredentials(mediaType, options, secrets.seal)

function describeLibrary(library) {
  if (!library) return null
  return {
    id: library.id,
    mediaType: library.mediaType,
    name: library.name,
    rootPath: library.rootPath,
    layout: library.layout,
    // The type's declared defaults underneath whatever this library was given,
    // so a setting added to a type later reaches libraries created before it.
    options: withCredentials(library.mediaType, {
      ...mediaTypes.defaultOptions(mediaTypes.get(library.mediaType)),
      ...library.options,
    }, secrets.unseal),
  }
}

// A library as the renderer may see it: its credentials reduced to whether
// each one is set. The settings screen shows "saved" and offers to replace
// one; it has no reason to hold the key itself, and a renderer compromised by
// something it displayed would otherwise have it to send somewhere.
function forRenderer(library) {
  if (!library) return library
  const ids = credentialIds(library.mediaType)
  const options = { ...library.options }
  const credentialsSet = []
  for (const id of ids) {
    if (String(options[id] ?? '').trim()) credentialsSet.push(id)
    delete options[id]
  }
  return { ...library, options, credentialsSet }
}

// Seal any credential still stored as it was typed: every one saved before
// sealing existed, and any saved while no keychain was available. Run once at
// startup, after the backend is set.
function sealStoredCredentials(db) {
  let sealed = 0
  for (const row of librariesRepo.list(db)) {
    const next = sealOptions(row.mediaType, row.options ?? {})
    if (JSON.stringify(next) !== JSON.stringify(row.options ?? {})) {
      librariesRepo.update(db, row.id, { options: next })
      sealed++
    }
  }
  return sealed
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
    name: name ?? mediaTypes.get(mediaType)?.label ?? mediaType,
    rootPath,
    options: sealOptions(mediaType, { ...mediaTypes.defaultOptions(mediaTypes.get(mediaType)), ...options }),
  })
  if (existing && options) {
    librariesRepo.update(db, library.id, { options: { ...library.options, ...sealOptions(mediaType, options) } })
  }
  setActive(db, library.id)
  return describeLibrary(librariesRepo.get(db, library.id))
}

function updateLibrary(db, libraryId, patch = {}) {
  const library = librariesRepo.get(db, libraryId)
  if (!library) return null
  const next = { ...patch }
  if (patch.options) {
    // A blank credential means "leave it as it is": the renderer is never sent
    // the key, so a settings form saved without retyping it sends nothing.
    const given = { ...patch.options }
    for (const id of credentialIds(library.mediaType)) {
      if (!String(given[id] ?? '').trim()) delete given[id]
    }
    next.options = { ...library.options, ...sealOptions(library.mediaType, given) }
  }
  return describeLibrary(librariesRepo.update(db, libraryId, next))
}

function listLibraries(db) {
  return librariesRepo.list(db).map(describeLibrary)
}

function libraryOr(db, libraryId) {
  if (libraryId == null) return activeLibrary(db)
  return describeLibrary(librariesRepo.get(db, libraryId))
}

// --- the home screen -----------------------------------------------------

// A media type as the renderer sees it. Everything here is presentational
// except `status`, which is what makes a type the app cannot organise yet
// render as a "coming soon" card instead of being hardcoded out of the list.
function describeType(type) {
  if (!type) return null
  const {
    id, label, kind, service, status, unit, metric, icon, settings, roles, names,
    capabilities, idLabel, idField, templates, tokens, card, editFields, searchWith, dupeFields, searchHint,
  } = type
  return {
    id, label, kind, service, status, unit, metric, icon, settings, idLabel, idField,
    roles,
    // What the review card puts in each of its slots, what the edit drawer
    // asks for, and what makes two items the same one. All of it is field
    // names rather than values, so the renderer fills a card for a film
    // without ever having been told what a film is.
    card: card ?? null,
    editFields: editFields ?? [],
    searchWith: searchWith ?? null,
    dupeFields: dupeFields ?? [],
    searchHint: searchHint ?? null,
    // The layout presets this type offers and the tokens a hand-written
    // pattern may use, so the settings screen can offer both without knowing
    // that an audiobook has a series.
    templates: templates ?? [],
    tokens: tokens ?? [],
    // The names of the differences a move would fix, so the review screen can
    // say "fixes author folder, series number" without knowing what an
    // audiobook is. Only a type with a name parser has them.
    diffLabels: diffVocabulary(type).labels,
    diffOrder: diffVocabulary(type).order,
    capabilities,
  }
}

function mediaTypeList() {
  return mediaTypes.list().map(describeType)
}

function describeTypeFor(db, libraryId) {
  const library = libraryOr(db, libraryId)
  return library ? describeType(mediaTypes.get(library.mediaType)) : null
}

// The fourth card metric, which differs per type. Only a type whose phase has
// landed can answer one; the rest report null and the card shows a dash rather
// than a confident zero.
function extraMetric(db, type) {
  if (type?.metric?.id === 'cachedLookups') return cacheRepo.count(db, type.provider)
  return null
}

// One card per library, ready to render.
//
// `isScanning` is asked rather than read from the database: a scan in flight
// lives in the main process's enrichment map, so a crash mid-scan cannot leave
// a library claiming to be scanning forever.
function libraryCards(db, { isScanning = () => false } = {}) {
  return librariesRepo.list(db).map(row => {
    const library = describeLibrary(row)
    const type = mediaTypes.get(library.mediaType)
    const { scan, items, issues } = librariesRepo.overview(db, library.id)
    return {
      ...library,
      type: describeType(type),
      scanId: scan?.id ?? null,
      metrics: {
        items,
        issues,
        lastScannedAt: scan?.finishedAt ?? scan?.startedAt ?? null,
        extra: extraMetric(db, type),
      },
      missingCredentials: mediaTypes.missingCredentials(type, library).map(c => c.id),
      state: mediaTypes.libraryState({ type, library, scan, issues, scanning: isScanning(library.id) }),
    }
  })
}

// Deliberately not `ensureLibrary`. The add-library flow has been handed a
// media type and a name and means to create something; `ensure` exists so that
// re-scanning a known root does not fork a second library out of it. Pointing
// the flow at a root that already has a library of that type opens it instead
// of creating a duplicate — the caller is told which happened so it can say so.
function addLibrary(db, { mediaType, rootPath, name, options = {} } = {}) {
  const type = mediaTypes.get(mediaType)
  if (!type) throw new Error(`unknown media type: ${mediaType}`)

  const existing = librariesRepo.byRoot(db, rootPath, mediaType)
  if (existing) {
    setActive(db, existing.id)
    return { library: describeLibrary(existing), created: false }
  }

  const id = librariesRepo.create(db, {
    mediaType,
    rootPath,
    name: String(name ?? '').trim() || type.label,
    // Whatever the flow was told, on top of the type's own declared defaults.
    options: sealOptions(mediaType, { ...mediaTypes.defaultOptions(type), ...options }),
  })
  setActive(db, id)
  return { library: describeLibrary(librariesRepo.get(db, id)), created: true }
}

// Removing a library takes its scans, items and issues with it — the foreign
// keys cascade — and never touches a file on disk. `moves.log` stays where it
// is, next to the library, which is the whole reason the log lives there and
// not in here; the `move_batch` mirror keeps its rows with a null library.
function removeLibrary(db, libraryId) {
  const library = librariesRepo.get(db, libraryId)
  if (!library) return false

  librariesRepo.remove(db, libraryId)
  if (settingsRepo.get(db, ACTIVE_LIBRARY) === libraryId) {
    const next = librariesRepo.list(db)[0]
    if (next) setActive(db, next.id)
    else settingsRepo.remove(db, ACTIVE_LIBRARY)
  }
  return true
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

// --- row ↔ item ----------------------------------------------------------

// An item row in the shape the renderer works in. Absolute paths and
// `segments` are derived from the library root rather than stored, so
// remounting the library somewhere else does not invalidate the scan.
//
// The type is optional because most readers only want the generic shape. When
// it is given, the fields the type reads off a folder name and the scan facts
// it kept in `extra` are merged back on, so an item rebuilt from its row is
// indistinguishable from one fresh out of the scanner.
function toItem(root, item, type = null) {
  const absolute = path.join(root, item.relPath)
  const out = {
    path: absolute,
    relativePath: item.relPath,
    // Folder or file. Which checks preflight applies and which executor path
    // runs both turn on this, so it travels with the item rather than being
    // inferred from the type.
    kind: item.kind ?? 'folder',
    depth: item.depth,
    segments: item.relPath.split(path.sep),
    folderName: item.name,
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
    out.multiDisc = true
    out.discCount = item.extra.discCount ?? null
  }

  // What the type reads off the name, and then what the scan worked out on top
  // of it. `extra` wins, deliberately: the name is only one of the things a
  // scan looks at, and for two media types it is the weaker one. A television
  // episode called `03.mkv` takes its season from the folder holding it, and a
  // track called `04.flac` takes almost everything from its tags — so an item
  // rebuilt from its row out of the name alone would come back knowing less
  // than the scan that stored it, and the edit drawer would re-propose it into
  // the wrong place.
  //
  // Neither may touch the core's own fields above: `kind` decides which
  // preflight guard applies, and it is not a media type's to overwrite.
  const named = type?.fieldsFromName?.(item.folderName ?? item.name) ?? {}
  for (const [key, value] of Object.entries({ ...named, ...(item.extra ?? {}) })) {
    if (!(key in out)) out[key] = value
  }
  return out
}

// The reverse: what enrichment and the edit drawer hand back, ready for the
// items repo.
function toRecord(item, { matchScore = 0, type = null } = {}) {
  return {
    relPath: item.relativePath,
    // Which field of the metadata is the provider's id is the type's answer.
    externalId: type ? type.externalIdOf(item.metadata) : (item.metadata?.asin ?? null),
    metadata: item.metadata ?? null,
    matchScore,
    confidence: item.confidence ?? 0,
    proposedRelPath: item.proposedRelativePath ?? null,
    diff: storedDiff(item.diff),
    structural: !!item.structural,
    cosmetic: !!item.cosmetic,
    pending: !!item.pending,
    edited: !!item.edited,
    lookupError: item.lookupError ?? null,
    issues: item.issues ?? [],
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
  forRenderer, sealStoredCredentials,
  mediaTypeList, describeTypeFor, libraryCards, addLibrary, removeLibrary,
  currentScan, describeScan, clearScans, scanSummary,
  toItem, toRecord, relativeWithin,
  MEDIA_TYPE, ACTIVE_LIBRARY,
}
