const fs = require('fs')
const path = require('path')
const { isInsideRoot } = require('./paths')

// Validate a batch of proposed moves against the saved scan and disk state
// before any fs op runs. Returns results parallel to the input: passing items
// have { ok: true }, failures have { ok: false, reason }. The caller skips
// failures and moves the rest.
//
// Every check here is media-agnostic but one: whether a directory on the
// destination path is itself an item. What makes a folder an item is the media
// type's answer, so it is asked for rather than assumed — the file reading
// stays here, the rule comes from the type.

function itemFolderTest(looksLikeItemFolder) {
  return dir => {
    try {
      return !!looksLikeItemFolder(fs.readdirSync(dir, { withFileTypes: true }))
    } catch {
      return false
    }
  }
}

// Every directory that would have to exist for `to` to be created, from just
// below the library root down to the destination's immediate parent.
function ancestorsWithin(to, libraryPath) {
  const out = []
  let dir = path.dirname(to)
  while (isInsideRoot(dir, libraryPath) && path.resolve(dir) !== path.resolve(libraryPath)) {
    out.push(dir)
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return out
}

function preflight(approved, trusted, libraryPath, { looksLikeItemFolder } = {}) {
  if (typeof looksLikeItemFolder !== 'function') {
    // Not a default: without it the nesting guard below would quietly pass
    // everything, which is the one failure mode that puts a book inside
    // another book.
    throw new Error('preflight needs the media type\'s looksLikeItemFolder')
  }
  if (!libraryPath) {
    return approved.map(() => ({ ok: false, reason: 'no library path in session' }))
  }
  const isItemFolder = itemFolderTest(looksLikeItemFolder)
  const byTrustedPath = new Map((trusted?.items ?? []).map(i => [i.path, i]))
  const destCounts = new Map()
  const sources = new Set()
  for (const p of approved) {
    if (p?.proposedPath) {
      destCounts.set(p.proposedPath, (destCounts.get(p.proposedPath) ?? 0) + 1)
    }
    if (p?.path) sources.add(path.resolve(p.path))
  }

  return approved.map(p => {
    const from = p?.path
    const to = p?.proposedPath

    const known = byTrustedPath.get(from)
    if (!known) return { ok: false, reason: 'not in current session' }
    if (known.proposedPath !== to) return { ok: false, reason: 'proposal changed since scan' }
    if (!to || from === to) return { ok: false, reason: 'no change' }

    if (!isInsideRoot(from, libraryPath)) return { ok: false, reason: 'source outside library root' }
    if (!isInsideRoot(to, libraryPath)) return { ok: false, reason: 'destination outside library root' }

    let stat
    try { stat = fs.lstatSync(from) } catch { return { ok: false, reason: 'source no longer exists' } }
    if (!stat.isDirectory()) return { ok: false, reason: 'source is not a directory' }

    if (destCounts.get(to) > 1) return { ok: false, reason: 'another approved move targets the same destination' }

    // Moving a folder beneath itself is not a rename, it is a loop.
    if (isInsideRoot(to, from)) return { ok: false, reason: 'destination is inside the source folder' }

    // The executor creates the destination's parent chain with mkdir -p, which
    // happily succeeds when one of those directories already exists as a book
    // folder — and the book then lands *inside* the other book. That happens
    // whenever a book folder shares a name with a series folder some other
    // book needs, which is precisely the mess this tool is pointed at.
    for (const ancestor of ancestorsWithin(to, libraryPath)) {
      if (sources.has(path.resolve(ancestor))) {
        return { ok: false, reason: 'a folder on the destination path is itself being moved' }
      }
      if (fs.existsSync(ancestor)) {
        if (!fs.statSync(ancestor).isDirectory()) {
          return { ok: false, reason: 'a file blocks the destination path' }
        }
        if (isItemFolder(ancestor)) {
          return { ok: false, reason: 'destination would nest this book inside another book' }
        }
      }
    }

    // Distinguish a true collision from a case-only rename on case-insensitive
    // filesystems — for those, renameSync handles it but only if from === to
    // ignoring case, which we've already ruled out above.
    if (fs.existsSync(to)) return { ok: false, reason: 'destination already exists' }

    return { ok: true }
  })
}

module.exports = { preflight }
