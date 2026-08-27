const { parseMovieFolder } = require('./folder-name')

// The single most notable thing about a movie folder's *name*. Everything here
// is answered from the name and the depth alone — what metadata later
// disagrees with is an issue, not a classification.

// A film's edition already written the way Plex and Jellyfin read it. A folder
// that says `{edition-Director's Cut}` is not carrying its edition in the
// title; one that says "Blade Runner Final Cut" is.
const CANONICAL_EDITION_RE = /\{\s*edition-/i

function normalizeTitle(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

// How two copies of one film are recognised before either has been looked up:
// an id written into the name is definitive, otherwise the title and year
// together. Title alone would group a remake with its original.
function nameKey(parsed) {
  if (parsed.tmdbId) return `tmdb:${parsed.tmdbId}`
  if (parsed.imdbId) return `imdb:${parsed.imdbId}`
  const title = normalizeTitle(parsed.title)
  if (!title || !parsed.year) return null
  return `ty:${title}:${parsed.year}`
}

// True when a film is not directly under the library root — on a genre shelf,
// or in a folder someone dumped downloads into. Plex reads those perfectly
// well; this tool proposes one place for everything, so it is worth saying.
function isShelved(item) {
  return (item.segments?.length ?? 1) > 1
}

function classify(item) {
  const parsed = parseMovieFolder(item.folderName)

  // A film with no folder of its own. It outranks everything about the name,
  // because it is the thing that has to change first.
  if (item.kind === 'file') return 'no_folder'

  // Nothing recoverable — the name was all resolution and release group.
  if (!parsed.title) return 'anomaly'
  if (!parsed.year) return 'missing_year'
  if (parsed.edition && !CANONICAL_EDITION_RE.test(item.folderName)) return 'edition_in_title'
  return 'clean'
}

// One pass over the library: duplicates need every folder in hand, and being
// shelved is reported alongside the name's own verdict rather than instead of
// it, so a badly-named film on a shelf shows both.
function classifyAll(items) {
  const byKey = new Map()
  for (const item of items) {
    const key = nameKey(parseMovieFolder(item.folderName))
    if (!key) continue
    byKey.set(key, (byKey.get(key) ?? 0) + 1)
  }

  return items.map(item => {
    const shelved = isShelved(item)
    const key = nameKey(parseMovieFolder(item.folderName))
    if (key && byKey.get(key) > 1) return { ...item, classification: 'duplicate', shelved }
    return { ...item, classification: classify(item), shelved }
  })
}

module.exports = { classify, classifyAll, isShelved, nameKey }
