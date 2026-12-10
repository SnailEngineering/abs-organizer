// The renderer's Content-Security-Policy, in one place.
//
// The main process sends it as a header on every response, which is the
// policy Electron enforces (for `file://` too — see TODO.md, Verified facts).
// The built `index.html` carries the same policy in a <meta> tag, written in
// by vite.config.js from this module, so that nobody reading the page sees a
// weaker policy than the one that governs it and comes to rely on that one.
// The dev server's page has no <meta>: Vite and React's refresh need inline
// and eval'd script, which only the dev header allows.

// Cover art per media type: Audible's CDN for audiobooks, TMDB's own image
// host for movies and TV, and the Internet Archive's Cover Art Archive for
// music. The archive.org entries are both load-bearing, not redundant —
// coverartarchive.org 307s to a bare archive.org URL, which itself 302s to
// whichever numbered subdomain actually has the bytes (dn710101.ca.archive.org
// and the like), so the wildcard covers the hop the bare origin cannot.
// Everything else the renderer needs is bundled; network calls all happen in
// the main process, so the renderer has no reason to reach anywhere else.
export const IMAGE_HOSTS = [
  'https://m.media-amazon.com',
  'https://*.media-amazon.com',
  'https://*.ssl-images-amazon.com',
  'https://image.tmdb.org',
  'https://archive.org',
  'https://*.archive.org',
].join(' ')

export const DEV_ORIGIN = 'http://localhost:5173'

export function contentSecurityPolicy({ dev = false } = {}) {
  if (dev) {
    // Vite serves modules over HTTP and pushes updates over a websocket.
    return [
      `default-src 'self' ${DEV_ORIGIN}`,
      `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${DEV_ORIGIN}`,
      `style-src 'self' 'unsafe-inline' ${DEV_ORIGIN}`,
      `img-src 'self' data: blob: ${IMAGE_HOSTS}`,
      `connect-src 'self' ${DEV_ORIGIN} ws://localhost:5173`,
      "object-src 'none'",
      "frame-src 'none'",
    ].join('; ')
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${IMAGE_HOSTS}`,
    "connect-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
  ].join('; ')
}
