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
function getJson(url, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  return new Promise(resolve => {
    const req = https.get(url, { headers: { 'User-Agent': USER_AGENT } }, res => {
      const status = res.statusCode
      if (status !== 200 && status !== 404) {
        res.resume()
        resolve({ error: `HTTP ${status}` })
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

// Simple per-host serial rate limiter. Returns a function to await before
// each request against that host.
function rateLimiter(minIntervalMs) {
  let last = 0
  return async function throttle() {
    const wait = minIntervalMs - (Date.now() - last)
    if (wait > 0) await new Promise(r => setTimeout(r, wait))
    last = Date.now()
  }
}

module.exports = { getJson, rateLimiter }
