const path = require('path')
const { sanitizeSegment } = require('../../paths')
const { getJson, rateLimiter } = require('../../http')
const audible = require('./audible')
const { rankCandidates } = require('../../match')
const { cleanAuthorNames } = require('./names')

const BASE_URL = 'https://api.audnex.us'

// Minimum fuzzy score for a title-search hit to be accepted automatically.
// Calibrated against the messy-export patterns: genuine matches for
// run-together folder names land at 0.55–1.0, while plausible-but-wrong
// first hits land near 0.40. Anything below this is reported as "no match"
// so the user resolves it in the edit drawer rather than being handed a
// confident-looking wrong answer.
const MIN_AUTO_MATCH_SCORE = 0.5

const throttle = rateLimiter(1000)

let _cancelled = false

function cancel() { _cancelled = true }
function resetCancel() { _cancelled = false }
function isCancelled() { return _cancelled }

// Audnexus answers 404 for both "no such book" and "this ASIN is not sold in
// the configured region" — the latter is common and actionable, so the reason
// is carried through instead of being flattened into a bare miss.
function notFoundReason(body) {
  const code = body?.error?.code
  if (code === 'REGION_UNAVAILABLE') return 'region_unavailable'
  return code ? String(code).toLowerCase() : null
}

async function fetchByAsin(asin, region = 'us') {
  await throttle()
  const params = region && region !== 'us' ? `?region=${encodeURIComponent(region)}` : ''
  const res = await getJson(`${BASE_URL}/books/${encodeURIComponent(asin)}${params}`)
  if (res.notFound) return { notFound: true, reason: notFoundReason(res.body) }
  return res
}

function normalize(book) {
  return {
    asin: book.asin ?? null,
    title: book.title ?? 'Unknown Title',
    subtitle: book.subtitle ?? null,
    authors: cleanAuthorNames((book.authors ?? []).map(a => a.name)),
    narrators: (book.narrators ?? []).map(n => n.name).filter(Boolean),
    seriesName: book.seriesPrimary?.name ?? null,
    seriesPosition: book.seriesPrimary?.position != null ? String(book.seriesPrimary.position) : null,
    coverUrl: book.image ?? null,
    source: 'audnexus',
  }
}

// Turn a folder name into a search query. Folder names arrive damaged in
// several documented ways — CamelCase run-together exports, `_ep#` suffixes,
// embedded ASINs, series-number prefixes — and Audible's search tolerates
// leftover noise better than it tolerates missing word boundaries.
function cleanTitle(name) {
  return String(name ?? '')
    .replace(/_ep\d+$/i, '')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/^\d+(\.\d+)?\s*-\s*/, '')
    .replace(/[_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
}

// Search Audible and return the best-scoring candidate, or null when nothing
// clears MIN_AUTO_MATCH_SCORE. Returns the score alongside so confidence
// reflects the real strength of the match.
async function searchBestMatch(title, author, region) {
  const { results, error } = await audible.searchBooks(title, { author, region })
  if (error) return { match: null, score: 0, error }
  if (results.length === 0) return { match: null, score: 0, error: null }

  const ranked = rankCandidates({ title, author }, results)
  const best = ranked[0]
  if (best.matchScore < MIN_AUTO_MATCH_SCORE) return { match: null, score: best.matchScore, error: null }

  const { matchScore, ...metadata } = best
  return { match: metadata, score: matchScore, error: null }
}

// Returns { metadata, error, fromCache, matchScore, notFoundReason }.
// metadata is null when nothing matched; error is set only on network/HTTP
// failure. `cache` is optional; when provided it both reads (skipping network
// calls) and writes (storing hits and confirmed-not-found results).
async function fetchMetadata(folder, cache = null, { region = 'us' } = {}) {
  if (_cancelled) return { metadata: null, error: null, fromCache: false, matchScore: 0 }

  if (folder.asin) {
    const cached = cache?.getById(folder.asin)
    if (cached?.metadata) {
      // A stale hit is served straight away; the caller refreshes it behind
      // the scenes so the next scan is current.
      return { metadata: cached.metadata, error: null, fromCache: true, matchScore: 1, stale: !!cached.stale }
    }
    if (!cached?.notFound) {
      const res = await fetchByAsin(folder.asin, region)
      if (res.data) {
        const meta = normalize(res.data)
        cache?.setById(folder.asin, { metadata: meta })
        return { metadata: meta, error: null, fromCache: false, matchScore: 1 }
      }
      if (res.notFound) {
        // A region miss is a property of the configured region, not of the
        // book, so it is not cached as a permanent negative.
        if (res.reason !== 'region_unavailable') {
          cache?.setById(folder.asin, { metadata: null, notFound: true, reason: res.reason })
        }
      } else if (res.error) {
        return { metadata: null, error: res.error, fromCache: false, matchScore: 0 }
      }
    }
    // fall through to title search — the ASIN may be stale or region-locked
  }

  const title = cleanTitle(folder.folderName)
  const author = folder.segments.length > 1 ? folder.segments[0] : null

  const cached = cache?.getBySearch(title, author)
  if (cached?.metadata) {
    return {
      metadata: cached.metadata, error: null, fromCache: true,
      matchScore: cached.matchScore ?? 0, stale: !!cached.stale,
    }
  }
  if (cached?.notFound) {
    return { metadata: null, error: null, fromCache: true, matchScore: cached.matchScore ?? 0 }
  }

  const { match, score, error } = await searchBestMatch(title, author, region)
  if (error) return { metadata: null, error, fromCache: false, matchScore: 0 }

  if (match) {
    cache?.setBySearch(title, author, { metadata: match, matchScore: score })
    if (match.asin) cache?.setById(match.asin, { metadata: match })
    return { metadata: match, error: null, fromCache: false, matchScore: score }
  }

  cache?.setBySearch(title, author, { metadata: null, notFound: true, matchScore: score })
  return { metadata: null, error: null, fromCache: false, matchScore: score }
}

// Format a series position for the folder prefix. Returns null for anything
// that is not a number, so a bad value falls back to an unnumbered folder
// rather than producing one literally named "NaN - Title".
function formatPosition(seriesPosition) {
  if (seriesPosition == null || seriesPosition === '') return null
  const pos = parseFloat(seriesPosition)
  if (!Number.isFinite(pos) || pos < 0) return null
  return Number.isInteger(pos) ? String(pos).padStart(2, '0') : String(pos)
}

// Audnexus is inconsistent about subtitles: some records keep them in the
// separate `subtitle` field, others fold them into `title` ("FREE: The Future
// of a Radical Price"). Folder names stay short, so the subtitle is stripped
// when it can be identified.
function shortTitle(metadata) {
  const title = String(metadata?.title ?? '').trim()
  if (!title) return title

  const subtitle = String(metadata?.subtitle ?? '').trim()
  if (subtitle) {
    const lower = title.toLowerCase()
    const at = lower.lastIndexOf(subtitle.toLowerCase())
    if (at > 0) {
      const head = title.slice(0, at).replace(/[\s:—–-]+$/, '').trim()
      if (head) return head
    }
  }

  // No usable subtitle field: fall back to the first colon, which is how
  // Audible writes them. Requires text either side so "1984: " or ": Part 2"
  // alone cannot swallow the whole title.
  const split = title.match(/^(.+?):\s+\S/)
  return split ? split[1].trim() : title
}

// Titles a folder may already be using without it counting as wrong. Both the
// short form and the full official one are legitimate, so a folder matching
// either is left alone rather than renamed to the other — the point is to fix
// bad names, not to churn good ones.
function acceptableTitles(metadata) {
  return [shortTitle(metadata), String(metadata?.title ?? '').trim()].filter(Boolean)
}

function buildProposal(folder, metadata, libraryRoot, options = {}) {
  const { asin, authors, seriesName, seriesPosition } = metadata
  const title = options.keepTitle || shortTitle(metadata)
  const author = sanitizeSegment(authors[0] ?? 'Unknown Author') || 'Unknown Author'
  const cleanBookTitle = sanitizeSegment(title) || 'Unknown Title'
  const cleanSeries = seriesName ? sanitizeSegment(seriesName) : null
  const asinSuffix = asin ? ` [${asin}]` : ''
  const numStr = formatPosition(seriesPosition)

  // The assembled name is sanitised as a whole, not just its title part. The
  // ASIN and position are interpolated raw from metadata or from hand-entered
  // overrides, and a separator in either would otherwise turn one folder name
  // into a directory path and silently move the book somewhere else.
  const bookFolder = sanitizeSegment(
    numStr ? `${numStr} - ${cleanBookTitle}${asinSuffix}` : `${cleanBookTitle}${asinSuffix}`
  ) || 'Unknown Title'

  const parts = [libraryRoot, author]
  if (cleanSeries) parts.push(cleanSeries)
  parts.push(bookFolder)

  const proposedPath = parts.join(path.sep)
  const confidence = scoreConfidence(folder, metadata, options.matchScore)

  return {
    ...folder,
    metadata,
    proposedPath,
    confidence,
    changed: proposedPath !== folder.path,
  }
}

// Confidence in the *identification*, not in the desirability of the move.
// An exact ASIN round-trip is as certain as this app gets; a title search is
// only ever as good as its fuzzy score.
function scoreConfidence(folder, metadata, matchScore) {
  if (folder.asin && folder.asin === metadata.asin) return 1

  if (typeof matchScore === 'number' && matchScore > 0) {
    const lastName = metadata.authors?.[0]?.split(' ').pop() ?? ''
    const authorBonus = lastName && folder.relativePath.includes(lastName) ? 0.05 : 0
    return Math.max(0, Math.min(0.95, matchScore + authorBonus))
  }

  let score = 0.5
  if (!folder.asin) score -= 0.1
  const lastName = metadata.authors?.[0]?.split(' ').pop() ?? ''
  if (lastName && folder.relativePath.includes(lastName)) score += 0.1
  return Math.max(0, Math.min(1, score))
}

// Edit-drawer helpers: a ranked candidate list for the match picker, and a
// single normalized ASIN lookup for when the user pastes an ASIN directly.
async function searchTitleMulti(title, author, { region = 'us' } = {}) {
  const { results, error } = await audible.searchBooks(title, { author, region })
  if (error) return { results: [], error }
  return { results: rankCandidates({ title, author }, results), error: null }
}

async function fetchOneByAsin(asin, { region = 'us' } = {}) {
  const res = await fetchByAsin(asin, region)
  if (res.data) return { metadata: normalize(res.data), error: null }
  if (res.notFound) {
    return {
      metadata: null,
      error: res.reason === 'region_unavailable'
        ? 'not available in the configured Audible region'
        : null,
    }
  }
  return { metadata: null, error: res.error ?? 'unknown error' }
}

module.exports = {
  fetchMetadata, buildProposal, fetchByAsin, normalize, cleanTitle,
  searchTitleMulti, fetchOneByAsin, searchBestMatch, formatPosition,
  shortTitle, acceptableTitles,
  cancel, resetCancel, isCancelled,
  MIN_AUTO_MATCH_SCORE,
}
