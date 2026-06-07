const https = require('https')
const path = require('path')
const { sanitizeSegment } = require('./paths')

const BASE_URL = 'https://api.audnex.us'
const RATE_LIMIT_MS = 1000
const REQUEST_TIMEOUT_MS = 15000
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

let lastRequest = 0
let _cancelled = false

function cancel() { _cancelled = true }
function resetCancel() { _cancelled = false }
function isCancelled() { return _cancelled }

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function rateLimit() {
  const wait = RATE_LIMIT_MS - (Date.now() - lastRequest)
  if (wait > 0) await sleep(wait)
  lastRequest = Date.now()
}

// Three-state result: { data } for a hit, { notFound: true } for a clean 404,
// { error } for network / parse / HTTP errors. This lets the UI distinguish
// "Audnexus has no record" from "we couldn't reach the API."
function get(url) {
  return new Promise(resolve => {
    const req = https.get(url, { headers: { 'User-Agent': 'abs-organizer/0.1.0' } }, res => {
      if (res.statusCode === 404) {
        res.resume()
        resolve({ notFound: true })
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        resolve({ error: `HTTP ${res.statusCode}` })
        return
      }
      let raw = ''
      let bytes = 0
      let aborted = false
      res.on('data', c => {
        if (aborted) return
        bytes += c.length
        if (bytes > MAX_RESPONSE_BYTES) {
          aborted = true
          req.destroy()
          resolve({ error: 'response too large' })
          return
        }
        raw += c
      })
      res.on('end', () => {
        if (aborted) return
        try { resolve({ data: JSON.parse(raw) }) }
        catch { resolve({ error: 'invalid JSON' }) }
      })
    })
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy()
      resolve({ error: 'request timed out' })
    })
    req.on('error', err => resolve({ error: err.message }))
  })
}

async function fetchByAsin(asin) {
  await rateLimit()
  return get(`${BASE_URL}/books/${encodeURIComponent(asin)}`)
}

async function searchByTitle(title, author) {
  await rateLimit()
  const params = new URLSearchParams({ title })
  if (author) params.set('author', author)
  const res = await get(`${BASE_URL}/books?${params}`)
  if (res.data) {
    return Array.isArray(res.data) && res.data.length > 0
      ? { data: res.data[0] }
      : { notFound: true }
  }
  return res
}

// Returns { metadata, error, fromCache } — metadata is null when not found,
// error is set only on network/HTTP failure. `cache` is optional; when
// provided it both reads (skipping network calls) and writes (storing
// hits and confirmed-not-found results).
async function fetchMetadata(folder, cache = null) {
  if (_cancelled) return { metadata: null, error: null, fromCache: false }

  if (folder.asin) {
    const cached = cache?.getByAsin(folder.asin)
    if (cached?.metadata) return { metadata: cached.metadata, error: null, fromCache: true }
    if (!cached?.notFound) {
      const res = await fetchByAsin(folder.asin)
      if (res.data) {
        const meta = normalize(res.data)
        cache?.setByAsin(folder.asin, { metadata: meta })
        return { metadata: meta, error: null, fromCache: false }
      }
      if (res.notFound) cache?.setByAsin(folder.asin, { metadata: null, notFound: true })
      else if (res.error) return { metadata: null, error: res.error, fromCache: false }
    }
    // fall through to title search
  }

  const title = cleanTitle(folder.folderName)
  const author = folder.segments.length > 1 ? folder.segments[0] : null

  const cached = cache?.getBySearch(title, author)
  if (cached?.metadata) return { metadata: cached.metadata, error: null, fromCache: true }
  if (cached?.notFound) return { metadata: null, error: null, fromCache: true }

  const res = await searchByTitle(title, author)
  if (res.data) {
    const meta = normalize(res.data)
    cache?.setBySearch(title, author, { metadata: meta })
    if (meta.asin) cache?.setByAsin(meta.asin, { metadata: meta })
    return { metadata: meta, error: null, fromCache: false }
  }
  if (res.notFound) cache?.setBySearch(title, author, { metadata: null, notFound: true })
  return { metadata: null, error: res.error ?? null, fromCache: false }
}

function normalize(book) {
  return {
    asin: book.asin ?? null,
    title: book.title ?? 'Unknown Title',
    authors: (book.authors ?? []).map(a => a.name).filter(Boolean),
    seriesName: book.seriesPrimary?.name ?? null,
    seriesPosition: book.seriesPrimary?.position ?? null,
    coverUrl: book.image ?? null,
  }
}

function buildProposal(folder, metadata, libraryRoot) {
  const { asin, title, authors, seriesName, seriesPosition } = metadata
  const author = sanitizeSegment(authors[0] ?? 'Unknown Author') || 'Unknown Author'
  const cleanTitle = sanitizeSegment(title) || 'Unknown Title'
  const cleanSeries = seriesName ? sanitizeSegment(seriesName) : null
  const asinSuffix = asin ? ` [${asin}]` : ''

  let bookFolder
  if (seriesPosition != null) {
    const pos = parseFloat(seriesPosition)
    const numStr = Number.isInteger(pos)
      ? String(pos).padStart(2, '0')
      : String(pos)
    bookFolder = `${numStr} - ${cleanTitle}${asinSuffix}`
  } else {
    bookFolder = `${cleanTitle}${asinSuffix}`
  }

  const parts = [libraryRoot, author]
  if (cleanSeries) parts.push(cleanSeries)
  parts.push(bookFolder)

  const proposedPath = parts.join(path.sep)
  const confidence = scoreConfidence(folder, metadata)

  return {
    ...folder,
    metadata,
    proposedPath,
    confidence,
    changed: proposedPath !== folder.path,
  }
}

function scoreConfidence(folder, metadata) {
  let score = 0.5
  if (folder.asin && folder.asin === metadata.asin) score += 0.4
  if (!folder.asin) score -= 0.1
  const lastName = metadata.authors[0]?.split(' ').pop() ?? ''
  if (lastName && folder.relativePath.includes(lastName)) score += 0.1
  return Math.max(0, Math.min(1, score))
}

function cleanTitle(name) {
  return name
    .replace(/_ep\d+$/i, '')
    .replace(/\s*\[[^\]]*\]\s*/g, '')
    .replace(/^\d+(\.\d+)?\s*-\s*/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
}

// Edit-drawer helpers: return multiple matches and a normalised single
// lookup, so the UI can show a picker.
async function searchTitleMulti(title, author) {
  await rateLimit()
  const params = new URLSearchParams({ title })
  if (author) params.set('author', author)
  const res = await get(`${BASE_URL}/books?${params}`)
  if (res.data && Array.isArray(res.data)) {
    return { results: res.data.slice(0, 10).map(normalize), error: null }
  }
  return { results: [], error: res.error ?? null }
}

async function fetchOneByAsin(asin) {
  const res = await fetchByAsin(asin)
  if (res.data) return { metadata: normalize(res.data), error: null }
  if (res.notFound) return { metadata: null, error: null }
  return { metadata: null, error: res.error ?? 'unknown error' }
}

module.exports = {
  fetchMetadata, buildProposal, fetchByAsin, searchByTitle,
  searchTitleMulti, fetchOneByAsin,
  cancel, resetCancel, isCancelled,
}
