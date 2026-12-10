const path = require('path')
const tmdbTv = require('./tmdb-tv')
const detect = require('./detect')
const classifier = require('./classifier')
const { names, parseEpisodeName } = require('./episode')
const { computeIssues } = require('./issues')
const { FILTERS } = require('./filters')
const { TOKENS, TEMPLATES } = require('./layout')
const { diffLocation } = require('../../structure')
const { compact } = require('../../match')

// The television media type. An episode is a *file*: the show and season
// folders above it are containers whose names an episode's own move corrects,
// which is why this type renames files and audiobooks never will.

const tv = {
  id: 'tv',
  label: 'TV Shows',
  kind: 'Plex · Jellyfin',
  service: 'TMDB metadata',
  status: 'ready',
  unit: 'Episodes',
  metric: { id: 'cachedLookups', label: 'Cached lookups' },
  // Namespaced apart from the movie cache: a show and a film can share a name,
  // and "Fargo" is both.
  provider: 'tmdb-tv',
  idLabel: 'Episode',
  idField: 'episodeId',
  icon: '<path d="M14 20h20a4 4 0 0 1 4 4v12a4 4 0 0 1-4 4H14a4 4 0 0 1-4-4V24a4 4 0 0 1 4-4ZM18 20l6-8m6 8-6-8"/>',

  settings: [
    {
      id: 'tmdbApiKey',
      label: 'TMDB API key',
      type: 'password',
      credential: true,
      help: 'The same key a movie library uses. Free from themoviedb.org.',
      link: { href: 'https://www.themoviedb.org/settings/api', label: 'Get a TMDB API key' },
    },
  ],

  // Three levels, and the episode is the last of them — a file, not a folder.
  roles: [
    { id: 'show', label: 'show folder' },
    { id: 'season', label: 'season folder' },
    { id: 'episode', label: 'episode file' },
  ],
  names,

  card: {
    placeholder: '📺',
    // The episode's own title reads as the heading, with which episode it is
    // beside it and the show it belongs to underneath.
    title: 'title',
    pill: 'slug',
    byline: 'showName',
  },

  editFields: [
    { id: 'showName', label: 'Show', required: true },
    { id: 'season', label: 'Season', pattern: '^\\d{1,4}$', patternHelp: 'A number — 0 is specials' },
    { id: 'episode', label: 'Episode', pattern: '^\\d{1,4}$', patternHelp: 'A number, e.g. 1' },
    { id: 'title', label: 'Episode title', placeholder: '(none)' },
    { id: 'showId', label: 'TMDB show ID', placeholder: '(none)', pattern: '^\\d+$', patternHelp: 'Numbers only, e.g. 136315' },
  ],
  searchWith: null,

  // Two episodes of one show in the same season are the same episode only if
  // they are the same number.
  dupeFields: ['showName', 'season', 'episode'],
  searchFields: ['showName', 'title', 'slug'],
  // What the search box says it looks through, in the words of the card.
  searchHint: 'show, episode title, S01E01',

  capabilities: {
    // An episode is a file, and moving one renames it. Declared, and enforced
    // in preflight and again in the executor.
    moves: 'file',
    renamesFiles: true,
  },

  // Approvable one at a time, never swept up by a bulk action. A special is
  // filed by a convention the user may not share; a file holding two episodes
  // cannot be renamed to one episode's name without losing the other.
  neverBulk: ['special', 'multi_episode'],

  filters: FILTERS,
  templates: TEMPLATES,
  tokens: TOKENS,

  // --- behaviour ----------------------------------------------------------

  detectItem: detect.detectItem,
  looksLikeItemFolder: detect.looksLikeItemFolder,
  filesIn: detect.filesIn,
  fieldsFromName: detect.fieldsFromName,

  identityOf: item => (item.episodeId ?? null),
  externalIdOf: metadata => metadata?.episodeId ?? null,

  // Everything the scan worked out that has no column of its own. The show and
  // season come from the *path*, so an item rebuilt from its row has to carry
  // them or it would be looked up by the abbreviation in its filename.
  extraFor: item => ({
    ...(item.show ? { show: item.show } : {}),
    ...(item.seasonFolder ? { seasonFolder: item.seasonFolder } : {}),
    ...(item.season != null ? { season: item.season } : {}),
    ...(item.episodes?.length ? { episodes: item.episodes } : {}),
    ...(item.absolute != null ? { absolute: item.absolute } : {}),
    ...(item.date ? { date: item.date } : {}),
    ...(item.sidecars?.length ? { sidecars: item.sidecars } : {}),
  }),

  classifyAll: classifier.classifyAll,
  computeIssues,

  identify: (item, cache, options) => tmdbTv.fetchMetadata(item, cache, options),
  search: (title, narrow, options) => tmdbTv.searchTitleMulti(title, narrow, options),
  fetchById: (id, options) => tmdbTv.fetchOneById(id, options),

  // Takes what `identify` reported in `refresh` — a show or a season, never
  // an episode id — since those are what the cache holds.
  refreshById: (target, cache, options) => tmdbTv.refresh(target, cache, options),

  // Where this episode would go, and how that differs from where it is.
  //
  // A file already carrying the episode's own title keeps it: providers
  // disagree about punctuation and the odd subtitle, and churning a correct
  // name into a differently-punctuated one fixes nothing.
  propose(item, metadata, root, { matchScore, pattern } = {}) {
    const build = options => {
      const proposal = tmdbTv.buildProposal(item, metadata, root, { matchScore, pattern, ...options })
      const proposedRelativePath = path.relative(root, proposal.proposedPath)
      return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, tv) }
    }

    const first = build()
    if (!first.diff.episodeTitle) return first

    const current = parseEpisodeName(item.folderName).title
    return current && compact(current) === compact(metadata.title)
      ? build({ keepTitle: current })
      : first
  },

  mergeOverrides(item, overrides = {}) {
    const current = item.metadata ?? {}
    const blank = value => (value === '' ? null : value)
    const asNumber = value => {
      const n = Number(value)
      return Number.isInteger(n) ? n : null
    }

    const season = overrides.season !== undefined ? asNumber(overrides.season) : (current.season ?? item.season ?? null)
    const episode = overrides.episode !== undefined ? asNumber(overrides.episode) : (current.episode ?? item.episodes?.[0] ?? null)

    return {
      showId: blank(overrides.showId ?? current.showId ?? null),
      showName: overrides.showName ?? current.showName ?? item.show ?? '',
      originalName: current.originalName ?? null,
      showYear: current.showYear ?? null,
      season,
      episode,
      // A hand-edited episode number is one episode, not a range: saying which
      // one it is settles it.
      episodes: overrides.episode !== undefined ? [episode] : (current.episodes ?? [episode]),
      title: overrides.title !== undefined ? (overrides.title || '') : (current.title ?? ''),
      airDate: current.airDate ?? null,
      coverUrl: current.coverUrl ?? null,
      episodeId: current.showId && season != null && episode != null
        ? `${current.showId}-s${season}e${episode}`
        : (current.episodeId ?? null),
      source: current.source ?? 'tmdb-tv',
    }
  },

  rebuild(item, metadata, root, { pattern } = {}) {
    const proposal = tmdbTv.buildProposal(item, metadata, root, { pattern })
    const proposedRelativePath = path.relative(root, proposal.proposedPath)
    return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, tv) }
  },
}

module.exports = tv
