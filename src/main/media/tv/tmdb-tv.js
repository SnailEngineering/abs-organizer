const path = require('path')
const { getJson, rateLimiter } = require('../../http')
const { similarity, sharesPrefix, round } = require('../../match')
const { render } = require('../../templates')
const { TOKENS, DEFAULT_PATTERN } = require('./layout')

const BASE_URL = 'https://api.themoviedb.org/3'
const IMAGE_BASE = 'https://image.tmdb.org/t/p/w342'
const REQUEST_INTERVAL_MS = 250

// A show's name is a much stronger signal than a film's: there is usually one
// series called "Severance", where there are three films called "The Mummy".
const MIN_AUTO_MATCH_SCORE = 0.6

const throttle = rateLimiter(REQUEST_INTERVAL_MS)

const NO_KEY = 'no TMDB API key configured'

function url(pathname, apiKey, params = {}) {
  const query = new URLSearchParams({ api_key: apiKey, ...params })
  return `${BASE_URL}${pathname}?${query}`
}

const yearOf = date => (/^(\d{4})/.exec(date ?? '') ?? [])[1] ?? null

// --- the show -------------------------------------------------------------

function normalizeShow(show) {
  return {
    showId: show.id != null ? String(show.id) : null,
    showName: show.name ?? show.original_name ?? 'Unknown Show',
    originalName: show.original_name ?? null,
    showYear: yearOf(show.first_air_date),
    coverUrl: show.poster_path ? `${IMAGE_BASE}${show.poster_path}` : null,
    // Which seasons exist and how long each is, which is what absolute
    // numbering has to be counted through.
    seasons: (show.seasons ?? [])
      .map(s => ({ season: s.season_number, episodeCount: s.episode_count ?? 0 }))
      .sort((a, b) => a.season - b.season),
  }
}

function scoreShow(query, candidate) {
  let score = Math.max(
    similarity(query, candidate.showName),
    similarity(query, candidate.originalName ?? '')
  )
  // A folder often carries the short name where the provider has the full one
  // — "Star Trek Strange New Worlds" against "Star Trek: Strange New Worlds".
  if (score < 1 && (sharesPrefix(query, candidate.showName) || sharesPrefix(query, candidate.originalName ?? ''))) {
    score = Math.max(score, 0.85)
  }
  return round(score)
}

// The show a folder names, resolved once and cached under that name: a library
// with two hundred episodes of one series must not ask two hundred times.
async function findShow(name, apiKey, cache) {
  if (!name) return { show: null, score: 0, error: null }

  const cached = cache?.getBySearch(name, null)
  if (cached?.metadata) {
    return { show: cached.metadata, score: cached.matchScore ?? 1, error: null, fromCache: true, stale: !!cached.stale }
  }
  if (cached?.notFound) return { show: null, score: cached.matchScore ?? 0, error: null, fromCache: true }

  if (!apiKey) return { show: null, score: 0, error: NO_KEY }
  await throttle()
  const res = await getJson(url('/search/tv', apiKey, { query: name, include_adult: 'false' }), { throttle })
  if (res.error) return { show: null, score: 0, error: res.error }

  const candidates = (res.data?.results ?? []).map(normalizeShow)
  const ranked = candidates
    .map(c => ({ ...c, matchScore: scoreShow(name, c) }))
    .sort((a, b) => b.matchScore - a.matchScore)
  const best = ranked[0]

  if (!best || best.matchScore < MIN_AUTO_MATCH_SCORE) {
    cache?.setBySearch(name, null, { metadata: null, notFound: true, matchScore: best?.matchScore ?? 0 })
    return { show: null, score: best?.matchScore ?? 0, error: null }
  }

  // The search result carries no season list, and absolute numbering cannot be
  // resolved without one. One more request against an id now known.
  const { matchScore, ...show } = best
  const full = await fetchShow(show.showId, apiKey)
  const resolved = full ?? show
  cache?.setBySearch(name, null, { metadata: resolved, matchScore })
  return { show: resolved, score: matchScore, error: null }
}

async function fetchShow(showId, apiKey) {
  if (!apiKey || !showId) return null
  await throttle()
  const res = await getJson(url(`/tv/${encodeURIComponent(showId)}`, apiKey), { throttle })
  return res.data ? normalizeShow(res.data) : null
}

// --- the season -----------------------------------------------------------

const seasonKey = (showId, season) => `${showId}:s${season}`

function normalizeEpisodes(data) {
  return (data?.episodes ?? []).map(e => ({
    episode: e.episode_number,
    title: e.name ?? '',
    airDate: e.air_date || null,
  }))
}

// One season's episode list, cached under the show and season it belongs to.
// Every episode of that season is then named without another request.
async function seasonEpisodes(showId, season, apiKey, cache) {
  if (showId == null || season == null) return null

  const key = seasonKey(showId, season)
  const cached = cache?.getById(key)
  if (cached?.metadata) return cached.metadata.episodes ?? []
  if (cached?.notFound) return null

  if (!apiKey) return null
  await throttle()
  const res = await getJson(url(`/tv/${encodeURIComponent(showId)}/season/${season}`, apiKey), { throttle })
  if (res.notFound) {
    cache?.setById(key, { metadata: null, notFound: true, reason: 'no such season' })
    return null
  }
  if (!res.data) return null

  const episodes = normalizeEpisodes(res.data)
  cache?.setById(key, { metadata: { episodes } })
  return episodes
}

// --- placing one file -----------------------------------------------------

// Anime is numbered straight through, so episode 30 of a show with 26-episode
// seasons is season two, episode four. Counted through the season list the
// provider gave, skipping season zero, which is specials and is not part of
// the running order.
function fromAbsolute(show, absolute) {
  let remaining = absolute
  for (const s of show?.seasons ?? []) {
    if (s.season === 0 || s.episodeCount <= 0) continue
    if (remaining <= s.episodeCount) return { season: s.season, episode: remaining }
    remaining -= s.episodeCount
  }
  return null
}

// A daily show is numbered by the date it went out. Every season is searched,
// newest first, since a date-numbered show is usually being added to.
async function fromDate(show, date, apiKey, cache) {
  const seasons = [...(show?.seasons ?? [])].filter(s => s.season > 0).reverse()
  for (const s of seasons) {
    const episodes = await seasonEpisodes(show.showId, s.season, apiKey, cache)
    const found = (episodes ?? []).find(e => e.airDate === date)
    if (found) return { season: s.season, episode: found.episode }
  }
  return null
}

// Which episode a file is, from whatever its name managed to say. Returns null
// rather than a guess: an episode filed as the wrong one is worse than an
// episode left alone, and is what the "no match" state is for.
async function placeEpisode(item, show, apiKey, cache) {
  if (item.season != null && item.episodes?.length > 0) {
    return { season: item.season, episode: item.episodes[0] }
  }
  if (item.absolute != null) return fromAbsolute(show, item.absolute)
  if (item.date) return fromDate(show, item.date, apiKey, cache)
  return null
}

const pad2 = n => String(n).padStart(2, '0')

// A file holding two episodes is named for both: "S01E01-E02". Naming it for
// one would lose the other, which is why these are never bulk-approved.
function episodeRange(metadata, pad = 2) {
  const numbers = metadata.episodes?.length > 1 ? metadata.episodes : [metadata.episode]
  const at = n => String(n).padStart(pad, '0')
  return numbers.map((n, i) => (i === 0 ? `E${at(n)}` : `-E${at(n)}`)).join('')
}

function normalize(show, placed, episode, item) {
  const episodes = item.episodes?.length > 1 ? item.episodes : [placed.episode]
  return {
    episodeId: `${show.showId}-s${placed.season}e${placed.episode}`,
    // How this file is referred to in one token — "S01E03", or "S01E01-E02"
    // for a file holding two. The review card shows it beside the title, where
    // a season and an episode as separate fields would read as two numbers.
    slug: `S${pad2(placed.season)}${episodeRange({ episode: placed.episode, episodes })}`,
    showId: show.showId,
    showName: show.showName,
    originalName: show.originalName ?? null,
    showYear: show.showYear,
    season: placed.season,
    episode: placed.episode,
    // Every episode this one file holds, so a two-parter can name both.
    episodes,
    title: episode?.title ?? '',
    airDate: episode?.airDate ?? null,
    coverUrl: show.coverUrl ?? null,
    source: 'tmdb-tv',
  }
}

// Returns { metadata, error, fromCache, matchScore }.
async function fetchMetadata(item, cache = null, { tmdbApiKey } = {}) {
  // The show comes from the folder rather than the file: a scene release
  // abbreviates the name ("Star.Trek.SNW") where the folder spells it out.
  const name = item.show || item.showFromName
  if (!name) return { metadata: null, error: null, fromCache: false, matchScore: 0 }

  const { show, score, error, fromCache, stale: showStale } = await findShow(name, tmdbApiKey, cache)
  if (error) return { metadata: null, error, fromCache: false, matchScore: 0 }
  if (!show) return { metadata: null, error: null, fromCache: !!fromCache, matchScore: score }

  const placed = await placeEpisode(item, show, tmdbApiKey, cache)
  if (!placed) return { metadata: null, error: null, fromCache: !!fromCache, matchScore: score }

  const episodes = await seasonEpisodes(show.showId, placed.season, tmdbApiKey, cache)
  const episode = (episodes ?? []).find(e => e.episode === placed.episode)

  // The season resolved but this episode is not in it — a file numbered past
  // the end of its season. Reported rather than filed under a title it does
  // not have.
  if (episodes && !episode) {
    return { metadata: null, error: null, fromCache: !!fromCache, matchScore: score }
  }

  // What was served past its age, named the way `refreshById` takes it: the
  // show under the folder name that found it, and the season under its show.
  // The episode's own id is neither, which is why `externalIdOf` will not do.
  const refresh = []
  if (showStale) refresh.push({ kind: 'show', name, showId: show.showId })
  if (cache?.getById(seasonKey(show.showId, placed.season))?.stale) {
    refresh.push({ kind: 'season', showId: show.showId, season: placed.season })
  }

  return {
    metadata: normalize(show, placed, episode, item),
    error: null,
    fromCache: !!fromCache,
    matchScore: score,
    stale: refresh.length > 0,
    refresh,
  }
}

// Fetch again what `fetchMetadata` reported stale, and write it back under the
// key it was read from. A show is cached under the folder name that found it,
// not its own name, so writing it under `showName` would leave the stale entry
// in place and add one that no scan ever reads.
async function refresh(target, cache, { tmdbApiKey } = {}) {
  if (!tmdbApiKey || !target) return false
  if (target.kind === 'show') {
    const show = await fetchShow(target.showId, tmdbApiKey)
    if (!show) return false
    const previous = cache?.getBySearch(target.name, null)
    cache?.setBySearch(target.name, null, { metadata: show, matchScore: previous?.matchScore ?? 1 })
    return true
  }
  if (target.kind === 'season') {
    await throttle()
    const res = await getJson(url(`/tv/${encodeURIComponent(target.showId)}/season/${target.season}`, tmdbApiKey), { throttle })
    if (!res.data) return false
    cache?.setById(seasonKey(target.showId, target.season), { metadata: { episodes: normalizeEpisodes(res.data) } })
    return true
  }
  return false
}

// --- the edit drawer ------------------------------------------------------

async function searchTitleMulti(title, _narrow, { tmdbApiKey } = {}) {
  if (!tmdbApiKey) return { results: [], error: NO_KEY }
  await throttle()
  const res = await getJson(url('/search/tv', tmdbApiKey, { query: title, include_adult: 'false' }), { throttle })
  if (res.error) return { results: [], error: res.error }
  const results = (res.data?.results ?? [])
    .map(normalizeShow)
    .map(c => ({ ...c, title: c.showName, matchScore: scoreShow(title, c) }))
    .sort((a, b) => b.matchScore - a.matchScore)
  return { results, error: null }
}

async function fetchOneById(id, { tmdbApiKey } = {}) {
  const show = await fetchShow(id, tmdbApiKey)
  return show ? { metadata: { ...show, title: show.showName }, error: null } : { metadata: null, error: null }
}

// --- the proposal ---------------------------------------------------------

function layoutValues(metadata, { keepTitle } = {}) {
  return {
    show: metadata.showName,
    year: metadata.showYear ?? null,
    season: metadata.season,
    // Rendered here rather than by the engine: one file may hold two episodes,
    // and a single padded number cannot say so.
    episode: episodeRange(metadata),
    title: keepTitle || metadata.title || null,
  }
}

function scoreConfidence(item, metadata, matchScore) {
  // The season and episode came out of the file's own name and the show
  // matched: that is as certain as television gets.
  const stated = item.season != null && item.episodes?.length > 0
  if (stated && typeof matchScore === 'number') return Math.max(0, Math.min(1, matchScore))
  if (typeof matchScore === 'number' && matchScore > 0) return Math.max(0, Math.min(0.9, matchScore * 0.9))
  return 0.4
}

function buildProposal(item, metadata, libraryRoot, options = {}) {
  const pattern = options.pattern || DEFAULT_PATTERN
  const segments = render(pattern, layoutValues(metadata, options), { tokens: TOKENS })

  // The last segment is the episode's name; the file keeps its own extension.
  if (segments.length > 0) {
    segments[segments.length - 1] += path.extname(item.folderName ?? '')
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
  fetchMetadata, buildProposal, layoutValues, episodeRange,
  normalizeShow, normalizeEpisodes, findShow, seasonEpisodes, fromAbsolute,
  scoreShow, searchTitleMulti, fetchOneById, refresh,
  MIN_AUTO_MATCH_SCORE, IMAGE_BASE, NO_KEY,
}
