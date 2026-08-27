const path = require('path')
const { getJson, rateLimiter } = require('../../http')
const { similarity, sharesPrefix, round } = require('../../match')
const { render } = require('../../templates')
const { TOKENS, DEFAULT_PATTERN } = require('./layout')
const { parseMovieFolder } = require('./folder-name')

const BASE_URL = 'https://api.themoviedb.org/3'
// TMDB serves posters from its own image host, at a size chosen by path.
const IMAGE_BASE = 'https://image.themoviedb.org/t/p/w342'

// TMDB asks for reasonable use rather than publishing a hard ceiling. Four a
// second is far below anything they would notice and still walks a
// five-hundred-film library in a couple of minutes.
const REQUEST_INTERVAL_MS = 250

// Minimum score for a search hit to be accepted without asking. A title *and*
// a year agreeing clears this comfortably; a title alone rarely should, since
// remakes share titles exactly — there are three films called "The Mummy".
const MIN_AUTO_MATCH_SCORE = 0.55

const throttle = rateLimiter(REQUEST_INTERVAL_MS)

let _cancelled = false
function cancel() { _cancelled = true }
function resetCancel() { _cancelled = false }
function isCancelled() { return _cancelled }

// A library with no key configured is not an error to retry — it is a setting
// to fill in, which the home card already says as "not configured".
const NO_KEY = 'no TMDB API key configured'

function url(pathname, apiKey, params = {}) {
  const query = new URLSearchParams({ api_key: apiKey, ...params })
  return `${BASE_URL}${pathname}?${query}`
}

const yearOf = releaseDate => (/^(\d{4})/.exec(releaseDate ?? '') ?? [])[1] ?? null

// TMDB's shape, reduced to the fields a proposal and a card need. `directors`
// is only present on a detail fetch — a search result carries no credits.
function normalize(movie) {
  return {
    tmdbId: movie.id != null ? String(movie.id) : null,
    imdbId: movie.imdb_id || null,
    title: movie.title ?? movie.original_title ?? 'Unknown Title',
    originalTitle: movie.original_title ?? null,
    year: yearOf(movie.release_date),
    releaseDate: movie.release_date || null,
    directors: (movie.credits?.crew ?? []).filter(c => c.job === 'Director').map(c => c.name),
    coverUrl: movie.poster_path ? `${IMAGE_BASE}${movie.poster_path}` : null,
    source: 'tmdb',
  }
}

// One film by its TMDB id, with credits, so the folder can carry an IMDb id
// and the card can name a director. Both cost nothing extra: TMDB appends
// credits to the same request.
async function fetchById(id, apiKey) {
  if (!apiKey) return { error: NO_KEY }
  await throttle()
  const res = await getJson(url(`/movie/${encodeURIComponent(id)}`, apiKey, { append_to_response: 'credits' }))
  if (res.notFound) return { notFound: true, reason: 'no such tmdb id' }
  return res
}

async function search(title, year, apiKey) {
  if (!apiKey) return { results: [], error: NO_KEY }
  await throttle()
  const params = { query: title, include_adult: 'false' }
  if (year) params.primary_release_year = year
  const res = await getJson(url('/search/movie', apiKey, params))
  if (res.error) return { results: [], error: res.error }
  return { results: (res.data?.results ?? []).map(normalize), error: null }
}

// How well a candidate answers what the folder name said. The year does the
// work a folder author does for audiobooks: it is the thing that separates two
// films sharing a title, so agreeing on it is a strong signal and disagreeing
// by more than a year is a strong one against.
function scoreCandidate({ title, year }, candidate) {
  let titleScore = Math.max(
    similarity(title, candidate.title),
    similarity(title, candidate.originalTitle ?? '')
  )
  // A folder often keeps the short title where the provider carries the full
  // one — "Dune" against "Dune: Part One".
  if (titleScore < 1 && (sharesPrefix(title, candidate.title) || sharesPrefix(title, candidate.originalTitle ?? ''))) {
    titleScore = Math.max(titleScore, 0.85)
  }

  if (!year || !candidate.year) return round(titleScore * 0.9)

  // A festival run and a wide release land in different years for the same
  // film, so one year out is not a disagreement.
  const gap = Math.abs(Number(year) - Number(candidate.year))
  if (gap === 0) return round(Math.min(1, titleScore * 0.8 + 0.2))
  if (gap === 1) return round(Math.min(1, titleScore * 0.85 + 0.1))
  // Further out than that, an exactly-matching title is the *reason* to doubt
  // it rather than to trust it: that is what a remake looks like. The halving
  // puts a perfect title with a wrong year just under the bar, so it is
  // reported as unmatched and settled by a person. The merely mistyped year is
  // already handled — a year search that finds nothing is retried without one,
  // and lands within a year of the truth.
  return round(titleScore * 0.5)
}

function rankCandidates(query, candidates) {
  return candidates
    .map(c => ({ ...c, matchScore: scoreCandidate(query, c) }))
    .sort((a, b) => b.matchScore - a.matchScore)
}

// Search, and take the best candidate if it clears the bar. A folder with a
// year that finds nothing is searched again without it: the year in the name
// is frequently the thing that is wrong.
async function searchBestMatch(title, year, apiKey) {
  let { results, error } = await search(title, year, apiKey)
  if (error) return { match: null, score: 0, error }

  if (results.length === 0 && year) {
    ;({ results, error } = await search(title, null, apiKey))
    if (error) return { match: null, score: 0, error }
  }
  if (results.length === 0) return { match: null, score: 0, error: null }

  const best = rankCandidates({ title, year }, results)[0]
  if (best.matchScore < MIN_AUTO_MATCH_SCORE) return { match: null, score: best.matchScore, error: null }

  const { matchScore, ...metadata } = best
  return { match: metadata, score: matchScore, error: null }
}

// A search hit carries no IMDb id and no credits, and the folder wants both.
// Filling them in is one more request against an id that is now known, and it
// is cached under that id for every later scan.
async function withDetail(match, cache, apiKey) {
  if (!match?.tmdbId) return match
  const cached = cache?.getById(match.tmdbId)
  if (cached?.metadata) return cached.metadata

  const res = await fetchById(match.tmdbId, apiKey)
  if (!res.data) return match
  const full = normalize(res.data)
  cache?.setById(full.tmdbId, { metadata: full })
  return full
}

// Returns { metadata, error, fromCache, matchScore }. `metadata` is null when
// nothing matched; `error` is set only on a network or configuration failure.
async function fetchMetadata(item, cache = null, { tmdbApiKey } = {}) {
  if (_cancelled) return { metadata: null, error: null, fromCache: false, matchScore: 0 }
  if (!tmdbApiKey) return { metadata: null, error: NO_KEY, fromCache: false, matchScore: 0 }

  // An id written into the folder name is definitive — no search can beat it.
  if (item.tmdbId) {
    const cached = cache?.getById(item.tmdbId)
    if (cached?.metadata) {
      return { metadata: cached.metadata, error: null, fromCache: true, matchScore: 1, stale: !!cached.stale }
    }
    if (!cached?.notFound) {
      const res = await fetchById(item.tmdbId, tmdbApiKey)
      if (res.data) {
        const meta = normalize(res.data)
        cache?.setById(meta.tmdbId, { metadata: meta })
        return { metadata: meta, error: null, fromCache: false, matchScore: 1 }
      }
      if (res.notFound) cache?.setById(item.tmdbId, { metadata: null, notFound: true, reason: res.reason })
      else if (res.error) return { metadata: null, error: res.error, fromCache: false, matchScore: 0 }
    }
    // fall through: the id in the name may simply be wrong
  }

  const { title, year } = parseMovieFolder(item.folderName)
  if (!title) return { metadata: null, error: null, fromCache: false, matchScore: 0 }

  const cached = cache?.getBySearch(title, year)
  if (cached?.metadata) {
    return { metadata: cached.metadata, error: null, fromCache: true, matchScore: cached.matchScore ?? 0, stale: !!cached.stale }
  }
  if (cached?.notFound) {
    return { metadata: null, error: null, fromCache: true, matchScore: cached.matchScore ?? 0 }
  }

  const { match, score, error } = await searchBestMatch(title, year, tmdbApiKey)
  if (error) return { metadata: null, error, fromCache: false, matchScore: 0 }

  if (match) {
    const full = await withDetail(match, cache, tmdbApiKey)
    cache?.setBySearch(title, year, { metadata: full, matchScore: score })
    return { metadata: full, error: null, fromCache: false, matchScore: score }
  }

  cache?.setBySearch(title, year, { metadata: null, notFound: true, matchScore: score })
  return { metadata: null, error: null, fromCache: false, matchScore: score }
}

// --- the edit drawer ------------------------------------------------------

async function searchTitleMulti(title, year, { tmdbApiKey } = {}) {
  const { results, error } = await search(title, year || null, tmdbApiKey)
  if (error) return { results: [], error }
  return { results: rankCandidates({ title, year }, results), error: null }
}

async function fetchOneById(id, { tmdbApiKey } = {}) {
  const res = await fetchById(id, tmdbApiKey)
  if (res.data) return { metadata: normalize(res.data), error: null }
  if (res.notFound) return { metadata: null, error: null }
  return { metadata: null, error: res.error ?? 'unknown error' }
}

// --- the proposal ---------------------------------------------------------

// What one film is worth to each token of a layout pattern. The only place the
// engine's vocabulary and TMDB's meet.
function layoutValues(metadata, { keepTitle, edition } = {}) {
  return {
    title: keepTitle || metadata.title,
    year: metadata.year ?? null,
    // The edition is the folder's, not the provider's: TMDB has one record for
    // a film and the library may hold two cuts of it. It reaches here either
    // from the folder being proposed for, or from a hand edit, which is why
    // the merged record carries one too.
    edition: edition ?? metadata.edition ?? null,
    imdbId: metadata.imdbId ?? null,
    tmdbId: metadata.tmdbId ?? null,
  }
}

// Confidence in the *identification*, not in the desirability of the move. An
// id round-trip is as certain as this gets; a search is only as good as its
// score.
function scoreConfidence(item, metadata, matchScore) {
  if (item.tmdbId && item.tmdbId === metadata.tmdbId) return 1
  if (item.imdbId && item.imdbId === metadata.imdbId) return 1
  if (typeof matchScore === 'number' && matchScore > 0) return Math.max(0, Math.min(0.95, matchScore))
  return item.year && item.year === metadata.year ? 0.6 : 0.4
}

function buildProposal(item, metadata, libraryRoot, options = {}) {
  const pattern = options.pattern || DEFAULT_PATTERN
  const segments = render(pattern, layoutValues(metadata, options), { tokens: TOKENS })

  // A film sitting loose is filed into a folder of its own and renamed to
  // match it, which is the shape a media server reads. Its extension is kept
  // exactly — preflight refuses a move that would change one, since renaming
  // .mkv to .mp4 transcodes nothing.
  if (item.kind === 'file' && segments.length > 0) {
    segments.push(`${segments[segments.length - 1]}${path.extname(item.folderName ?? '')}`)
  }

  const proposedPath = [libraryRoot, ...segments].join(path.sep)
  return {
    ...item,
    metadata,
    proposedPath,
    confidence: scoreConfidence(item, metadata, options.matchScore),
    changed: proposedPath !== item.path,
  }
}

module.exports = {
  fetchMetadata, buildProposal, layoutValues, normalize, search, fetchById,
  searchBestMatch, searchTitleMulti, fetchOneById, scoreCandidate, rankCandidates,
  cancel, resetCancel, isCancelled,
  MIN_AUTO_MATCH_SCORE, IMAGE_BASE, NO_KEY,
}
