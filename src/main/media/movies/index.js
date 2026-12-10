const path = require('path')
const tmdb = require('./tmdb')
const detect = require('./detect')
const classifier = require('./classifier')
const { names, parseMovieFolder } = require('./folder-name')
const { computeIssues } = require('./issues')
const { FILTERS } = require('./filters')
const { TOKENS, TEMPLATES } = require('./layout')
const { diffLocation } = require('../../structure')
const { compact } = require('../../match')

// The movie media type. Everything TMDB-shaped lives in this directory; the
// core asks through this object and never reaches past it.

const movies = {
  id: 'movies',
  label: 'Movies',
  kind: 'Plex · Jellyfin',
  service: 'TMDB metadata',
  status: 'ready',
  unit: 'Movies',
  metric: { id: 'cachedLookups', label: 'Cached lookups' },
  provider: 'tmdb',
  idLabel: 'TMDB ID',
  idField: 'tmdbId',
  icon: '<path d="M9 12h30v25H9zM9 20h30M17 12l-3 8m11-8-3 8m11-8-3 8"/>',

  // TMDB answers nothing without a key, which is what makes a movie library
  // render as "not configured" until one is filled in.
  settings: [
    {
      id: 'tmdbApiKey',
      label: 'TMDB API key',
      type: 'password',
      credential: true,
      help: 'TMDB answers nothing without one. A key is free from themoviedb.org.',
      link: { href: 'https://www.themoviedb.org/settings/api', label: 'Get a TMDB API key' },
    },
    {
      id: 'foldFlatFiles',
      label: 'File loose films into folders of their own',
      type: 'checkbox',
      default: false,
      help: 'Off, a film sitting loose in the library is reported and left alone. On, it is offered a folder named after it — the one thing here that moves files rather than folders, subtitles and artwork included.',
    },
  ],

  // One role: a film belongs directly under the library root. Anything above
  // it is a shelf, which the diff reports as a location it cannot name.
  roles: [
    { id: 'movie', label: 'movie folder' },
  ],
  names,

  card: {
    placeholder: '🎬',
    pill: 'year',
    byline: 'directors.0',
  },

  editFields: [
    { id: 'title', label: 'Title', required: true },
    {
      id: 'year', label: 'Year', placeholder: '(none)',
      pattern: '^\\d{4}$', patternHelp: 'Four digits, e.g. 2010',
    },
    { id: 'edition', label: 'Edition', placeholder: "(none) e.g. Director's Cut" },
    {
      id: 'imdbId', label: 'IMDb ID', placeholder: '(none)',
      pattern: '^tt\\d{6,10}$', patternHelp: 'Looks like tt1375666',
    },
    {
      id: 'tmdbId', label: 'TMDB ID', placeholder: '(none)',
      pattern: '^\\d+$', patternHelp: 'Numbers only, e.g. 27205',
    },
  ],
  searchWith: 'year',

  // Title *and* year: a title alone would call a remake a duplicate of its
  // original.
  dupeFields: ['title', 'year'],
  searchFields: ['title', 'year', 'directors'],
  // What the search box says it looks through, in the words of the card.
  searchHint: 'title, year, director',

  capabilities: {
    // A movie library is mostly folders, but a film can also be a loose file
    // with its subtitles beside it, and filing that means moving files.
    moves: 'folder',
    // Enforced in preflight and again in the executor. Declaring it is what
    // makes `foldFlatFiles` below possible at all.
    renamesFiles: true,
  },

  filters: FILTERS,
  templates: TEMPLATES,
  tokens: TOKENS,

  // --- behaviour ----------------------------------------------------------

  detectItem: detect.detectItem,
  looksLikeItemFolder: detect.looksLikeItemFolder,
  filesIn: detect.filesIn,
  fieldsFromName: detect.fieldsFromName,

  identityOf: item => item.tmdbId ?? item.imdbId ?? null,
  externalIdOf: metadata => metadata?.tmdbId ?? null,

  extraFor: item => ({
    ...(item.shelved ? { shelved: true } : {}),
    ...(item.discRip ? { discRip: true } : {}),
    // The files that travel with a loose film. Kept so an item rebuilt from
    // its row moves the same set the scan found beside it.
    ...(item.sidecars?.length ? { sidecars: item.sidecars } : {}),
  }),

  classifyAll: classifier.classifyAll,
  computeIssues,

  identify: (item, cache, options) => tmdb.fetchMetadata(item, cache, options),
  search: (title, year, options) => tmdb.searchTitleMulti(title, year, options),
  fetchById: (id, options) => tmdb.fetchOneById(id, options),

  async refreshById(id, cache, { tmdbApiKey } = {}) {
    const res = await tmdb.fetchById(id, tmdbApiKey)
    if (res.data) {
      cache.setById(id, { metadata: tmdb.normalize(res.data) })
      return true
    }
    if (res.notFound) cache.setById(id, { metadata: null, notFound: true, reason: res.reason })
    return false
  },

  // Where this film would go, and how that differs from where it is.
  //
  // A folder using the original-language title is not wrong — "Låt den rätte
  // komma in" is what that film is called — so a folder already using either
  // the title TMDB leads with or the original keeps what it has. The job is
  // fixing bad names, not churning good ones.
  propose(item, metadata, root, { matchScore, pattern } = {}) {
    const build = options => {
      const proposal = tmdb.buildProposal(item, metadata, root, {
        matchScore, pattern, edition: item.edition ?? null, ...options,
      })
      const proposedRelativePath = path.relative(root, proposal.proposedPath)
      return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, movies) }
    }

    const first = build()
    if (!first.diff.title) return first

    const current = parseMovieFolder(item.folderName).title
    const accepted = [metadata.title, metadata.originalTitle]
      .filter(Boolean).some(t => compact(t) === compact(current))
    return accepted ? build({ keepTitle: current }) : first
  },

  // What the edit drawer's fields mean, laid over what the item already has.
  // The edition is the folder's rather than the provider's — TMDB holds one
  // record for a film and a library may hold two cuts of it — so it is carried
  // on the merged record for the layout to read.
  mergeOverrides(item, overrides = {}) {
    const current = item.metadata ?? {}
    const blank = value => (value === '' ? null : value)
    return {
      tmdbId: blank(overrides.tmdbId ?? current.tmdbId ?? null),
      imdbId: blank(overrides.imdbId ?? current.imdbId ?? null),
      title: overrides.title ?? current.title ?? parseMovieFolder(item.folderName).title,
      originalTitle: current.originalTitle ?? null,
      year: overrides.year !== undefined ? blank(overrides.year) : (current.year ?? null),
      edition: overrides.edition !== undefined ? blank(overrides.edition) : (current.edition ?? item.edition ?? null),
      directors: current.directors ?? [],
      coverUrl: overrides.coverUrl ?? current.coverUrl ?? null,
      releaseDate: current.releaseDate ?? null,
      source: current.source ?? 'tmdb',
    }
  },

  // A hand-entered match is an explicit instruction, so no title is kept back
  // from it.
  rebuild(item, metadata, root, { pattern } = {}) {
    const proposal = tmdb.buildProposal(item, metadata, root, { pattern })
    const proposedRelativePath = path.relative(root, proposal.proposedPath)
    return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, movies) }
  },
}

module.exports = movies
