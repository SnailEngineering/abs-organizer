// What the app knows about each kind of library before any of them can scan.
//
// This is the presentational half of the media-type registry Phase 4 builds:
// the name, the icon, the vocabulary and — the one that earns its keep now —
// `status`, so a type the app cannot organise yet renders as a "coming soon"
// card instead of being hardcoded out of the home screen. Phase 4's
// `media/index.js` grows the behavioural half (`detectItem`, `identify`,
// `computeIssues`, `filters`) around these same ids.
//
// Icons are the paths from `design-sprint/home-screen.js`, on a 48×48 grid.

// Audible's catalog is region-scoped: Audnexus answers 404 REGION_UNAVAILABLE
// for a book not sold in the store it is asked about, including titles that are
// perfectly ordinary elsewhere. Without a way to say which store a library came
// from, those books simply never resolve.
const AUDIBLE_REGIONS = [
  { value: 'us', label: 'United States' },
  { value: 'uk', label: 'United Kingdom' },
  { value: 'ca', label: 'Canada' },
  { value: 'au', label: 'Australia' },
  { value: 'de', label: 'Germany' },
  { value: 'fr', label: 'France' },
  { value: 'es', label: 'Spain' },
  { value: 'it', label: 'Italy' },
  { value: 'in', label: 'India' },
  { value: 'jp', label: 'Japan' },
  { value: 'br', label: 'Brazil' },
]

const TYPES = [
  {
    id: 'audiobooks',
    label: 'Audiobooks',
    // The uppercase line across the top of the card: whose conventions this
    // library is being tidied into.
    kind: 'AudioBookshelf',
    service: 'Audible metadata',
    status: 'ready',
    // What one item is called, for the first card metric and the review screen.
    unit: 'Books',
    // The fourth card metric — the one that differs per type. `cachedLookups`
    // is answered from the provider's metadata cache; the rest wait for the
    // phase that implements them.
    metric: { id: 'cachedLookups', label: 'Cached lookups' },
    provider: 'audnexus',
    // What the add-library flow and the settings screen ask for, declared
    // rather than hardcoded in the renderer — a field marked `credential` is
    // also what decides whether a library is "not configured".
    settings: [
      {
        id: 'region',
        label: 'Audible region',
        type: 'select',
        options: AUDIBLE_REGIONS,
        default: 'us',
        help: 'Where your books were bought. Lookups for titles sold only in another store come back empty.',
      },
    ],
    icon: '<path d="M9 27v-3a15 15 0 0 1 30 0v3M9 27h5a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3v-10ZM39 27h-5a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h2a3 3 0 0 0 3-3V27Z"/>',
  },
  {
    id: 'movies',
    label: 'Movies',
    kind: 'Plex · Jellyfin',
    service: 'Titles, years & editions',
    status: 'coming-soon',
    unit: 'Movies',
    metric: { id: 'duplicates', label: 'Duplicates' },
    provider: 'tmdb',
    // TMDB will not answer without a key, which is what puts a movie library
    // into the `not configured` state until the user supplies one.
    settings: [
      {
        id: 'tmdbApiKey',
        label: 'TMDB API key',
        type: 'password',
        credential: true,
        help: 'TMDB answers nothing without one. A key is free from themoviedb.org.',
      },
    ],
    icon: '<path d="M9 12h30v25H9zM9 20h30M17 12l-3 8m11-8-3 8m11-8-3 8"/>',
  },
  {
    id: 'tv',
    label: 'TV shows',
    kind: 'Plex · Jellyfin',
    service: 'Shows, seasons & episodes',
    status: 'coming-soon',
    unit: 'Shows',
    metric: { id: 'episodes', label: 'Episodes' },
    provider: 'tmdb',
    settings: [
      {
        id: 'tmdbApiKey',
        label: 'TMDB API key',
        type: 'password',
        credential: true,
        help: 'TMDB answers nothing without one. A key is free from themoviedb.org.',
      },
    ],
    icon: '<path d="M8 14h32v22H8zM16 8l5 6m11-6-5 6M18 41h12"/>',
  },
  {
    id: 'music',
    label: 'Music',
    kind: 'Plex · Jellyfin',
    service: 'Album & artist cleanup',
    status: 'coming-soon',
    unit: 'Tracks',
    metric: { id: 'albums', label: 'Albums' },
    provider: 'musicbrainz',
    settings: [],
    icon: '<path d="M30 9v25.5a6.5 6.5 0 1 1-4-6V14l13-3v20.5a6.5 6.5 0 1 1-4-6V9.8L30 11Z"/>',
  },
]

const BY_ID = new Map(TYPES.map(t => [t.id, t]))

function list() {
  return TYPES
}

function get(id) {
  return BY_ID.get(id) ?? null
}

function isReady(id) {
  return get(id)?.status === 'ready'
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

module.exports = { list, get, isReady, defaultOptions, missingCredentials, libraryState, TYPES }
