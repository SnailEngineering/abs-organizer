const { pathToFileURL } = require('node:url')

// The renderer is one fixed document and never navigates on its own. In the
// packaged app it is loaded from a file, so "any file:// URL" would also let
// in whatever file was dropped on the window — and that page would load with
// the preload attached, holding the whole bridge: execute, undo, change a
// library's root. Only the app's own page is allowed, compared without its
// hash or query, which the app never uses for anything a page could abuse.
function allowedNavigation({ isDev, devOrigin, indexPath }) {
  if (isDev) {
    return url => {
      try { return new URL(url).origin === devOrigin } catch { return false }
    }
  }
  const index = pathToFileURL(indexPath).href
  return url => {
    try {
      const target = new URL(url)
      target.hash = ''
      target.search = ''
      return target.href === index
    } catch {
      return false
    }
  }
}

module.exports = { allowedNavigation }
