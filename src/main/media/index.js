// The media-type registry.
//
// One directory per type; adding a type means adding a directory and one line
// here. Everything the rest of the app knows about a kind of library it learns
// through this: the core never requires anything under a type's directory.
//
// A type has two halves. The descriptive half — name, icon, vocabulary, the
// settings it needs, and `status` — is what the home screen and the
// add-library flow render, and every type has it, including the ones with no
// implementation behind them yet. The behavioural half (`detectItem`,
// `identify`, `propose`, `computeIssues`, `filters`) exists only once a type's
// phase has landed, which is exactly what `status: 'ready'` means.

const TYPES = [
  require('./audiobooks'),
  require('./movies'),
  require('./tv'),
  require('./music'),
]

const BY_ID = new Map(TYPES.map(type => [type.id, type]))

function list() {
  return TYPES
}

function get(id) {
  return BY_ID.get(id) ?? null
}

function isReady(id) {
  return get(id)?.status === 'ready'
}

// The type, or a refusal that names it. Every core path that is about to use a
// type's behaviour goes through here, so "this type cannot do that yet" is one
// message in one place rather than a scatter of undefined-is-not-a-function.
function ready(id) {
  const type = get(id)
  if (!type) throw new Error(`unknown media type: ${id}`)
  if (type.status !== 'ready') throw new Error(`${type.label} libraries aren't supported yet`)
  return type
}

// The layout pattern a library is organised by.
//
// `library.layout` holds either one of the type's preset ids or a pattern the
// user wrote out. A library that has never chosen gets the type's first
// preset, which is what every library did before layouts were selectable.
function patternFor(type, layout) {
  const templates = type?.templates ?? []
  if (!layout) return templates[0]?.pattern ?? null
  return templates.find(t => t.id === layout)?.pattern ?? layout
}

// Which preset a library is on, or null when it is on a pattern of its own.
function presetFor(type, layout) {
  const templates = type?.templates ?? []
  if (!layout) return templates[0]?.id ?? null
  return templates.find(t => t.id === layout)?.id ?? null
}

// The defaults a new library of this type starts with, from the same field
// descriptors the settings screen renders.
function defaultOptions(type) {
  const out = {}
  for (const field of type?.settings ?? []) {
    if (field.default !== undefined) out[field.id] = field.default
  }
  return out
}

// Which of a type's declared credentials this library has not been given.
// Empty for a type that needs none, which is why `needsCredentials` does not
// need to be asked separately.
function missingCredentials(type, library) {
  const options = library?.options ?? {}
  return (type?.settings ?? [])
    .filter(f => f.credential && !String(options[f.id] ?? '').trim())
}

// The card's status pill. Ordered by what the user has to do about it: a type
// the app cannot organise at all outranks a missing key, which outranks
// anything about the library's own contents.
function libraryState({ type, library, scan, issues = 0, scanning = false } = {}) {
  if (!type || type.status === 'coming-soon') {
    return { id: 'coming_soon', label: 'Coming soon', tone: 'muted' }
  }
  if (missingCredentials(type, library).length > 0) {
    return { id: 'not_configured', label: 'Not configured', tone: 'danger' }
  }
  if (scanning || scan?.status === 'scanning' || scan?.status === 'enriching') {
    return { id: 'scanning', label: 'Scanning…', tone: 'warning' }
  }
  if (!scan) {
    return { id: 'never_scanned', label: 'Never scanned', tone: 'muted' }
  }
  if (issues > 0) {
    return { id: 'needs_attention', label: `${issues.toLocaleString()} need attention`, tone: 'warning' }
  }
  return { id: 'clean', label: 'Clean', tone: 'ok' }
}

module.exports = { list, get, ready, isReady, patternFor, presetFor, defaultOptions, missingCredentials, libraryState, TYPES }
