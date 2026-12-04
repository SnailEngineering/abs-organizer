const https = require('https')

const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
// Providers increasingly want a contactable User-Agent — MusicBrainz outright
// requires one — so identify the app and where to complain about it.
const { version } = require('../../package.json')
const USER_AGENT = `snail-wrangler/${version} (+https://github.com/SnailEngineering/snail-wrangler)`

// Three-state JSON GET: { data } for a hit, { notFound: true } for a clean
// 404, { error } for network / parse / HTTP errors. Callers use this to tell
// "the upstream has no record" apart from "we couldn't reach the upstream."
// On a 404 the body is still parsed when possible and returned as `body`, so
// callers can surface a specific reason (e.g. Audnexus REGION_UNAVAILABLE).
//
// A 429 or 503 is the upstream saying "not now", not "no": it is tried once
// more after the wait it asks for, rather than recorded as a failed lookup.
//
// `throttle` is the host's rate limiter, which the first request has already
// waited on. The retry takes its turn in the same queue, so it cannot land
// on top of another caller's request.
async function getJson(url, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, retries = 1, sleep = delay, throttle = null } = {}) {
  let res = await getOnce(url, { timeoutMs, maxBytes })
  for (let left = retries; res.retryAfterMs != null && left > 0; left--) {
    await sleep(res.retryAfterMs)
    await throttle?.()
    res = await getOnce(url, { timeoutMs, maxBytes })
  }
  if (res.retryAfterMs != null) {
    const { retryAfterMs, ...rest } = res
    return rest
  }
  return res
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

// How long a 429 or 503 asks to be left alone. `Retry-After` is seconds or an
// HTTP date; anything missing or unreasonable falls back to a short pause, and
// nothing waits longer than a minute — a lookup that has to wait longer than
// that is better reported than left hanging.
const DEFAULT_RETRY_MS = 2000
const MAX_RETRY_MS = 60000
function retryAfterMs(header, now = Date.now()) {
  if (header == null || header === '') return DEFAULT_RETRY_MS
  const seconds = Number(header)
  let ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now
  if (!Number.isFinite(ms) || ms < 0) ms = DEFAULT_RETRY_MS
  return Math.min(ms, MAX_RETRY_MS)
}

function getOnce(url, { timeoutMs, maxBytes }) {
  return new Promise(resolve => {
    const req = https.get(url, { headers: { 'User-Agent': USER_AGENT } }, res => {
      const status = res.statusCode
      if (status !== 200 && status !== 404) {
        res.resume()
        const busy = status === 429 || status === 503
        resolve(busy
          ? { error: `HTTP ${status}`, retryAfterMs: retryAfterMs(res.headers['retry-after']) }
          : { error: `HTTP ${status}` })
        return
      }

      let raw = ''
      let bytes = 0
      let aborted = false
      res.on('data', c => {
        if (aborted) return
        bytes += c.length
        if (bytes > maxBytes) {
          aborted = true
          req.destroy()
          resolve({ error: 'response too large' })
          return
        }
        raw += c
      })
      res.on('end', () => {
        if (aborted) return
        let parsed = null
        try { parsed = JSON.parse(raw) } catch { /* body may be empty or HTML */ }

        if (status === 404) {
          resolve({ notFound: true, body: parsed })
          return
        }
        if (parsed === null) {
          resolve({ error: 'invalid JSON' })
          return
        }
        resolve({ data: parsed })
      })
    })
    req.setTimeout(timeoutMs, () => {
      req.destroy()
      resolve({ error: 'request timed out' })
    })
    req.on('error', err => resolve({ error: err.message }))
  })
}

// Per-host rate limiter. Returns a function to await before each request
// against that host. Callers queue: each one waits for the one before it to
// take its turn, then for the interval. Computing the wait from a shared
// "last request" instead let callers arriving together all fire together —
// an edit-drawer search during enrichment, or a stale refresh behind a new
// scan — and for MusicBrainz, more than one a second is how a client gets
// blocked.
function rateLimiter(minIntervalMs, { now = Date.now, sleep = delay } = {}) {
  let last = -Infinity
  let queue = Promise.resolve()
  return function throttle() {
    const turn = queue.then(async () => {
      const wait = minIntervalMs - (now() - last)
      if (wait > 0) await sleep(wait)
      last = now()
    })
    queue = turn.catch(() => {})
    return turn
  }
}

module.exports = { getJson, rateLimiter, retryAfterMs }
