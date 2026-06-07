const fs = require('fs')
const { isInsideRoot } = require('./paths')

// Validate a batch of proposed moves against the saved session and disk state
// before any fs op runs. Returns { ok, results } where results is parallel
// to the input: passing items have { ok: true }, failures have
// { ok: false, reason }. The caller skips failures and moves the rest.

function preflight(approved, session, libraryPath) {
  if (!libraryPath) {
    return approved.map(() => ({ ok: false, reason: 'no library path in session' }))
  }
  const bySessionPath = new Map((session?.books ?? []).map(b => [b.path, b]))
  const destCounts = new Map()
  for (const p of approved) {
    if (p?.proposedPath) {
      destCounts.set(p.proposedPath, (destCounts.get(p.proposedPath) ?? 0) + 1)
    }
  }

  return approved.map(p => {
    const from = p?.path
    const to = p?.proposedPath

    const trusted = bySessionPath.get(from)
    if (!trusted) return { ok: false, reason: 'not in current session' }
    if (trusted.proposedPath !== to) return { ok: false, reason: 'proposal changed since scan' }
    if (!to || from === to) return { ok: false, reason: 'no change' }

    if (!isInsideRoot(from, libraryPath)) return { ok: false, reason: 'source outside library root' }
    if (!isInsideRoot(to, libraryPath)) return { ok: false, reason: 'destination outside library root' }

    let stat
    try { stat = fs.lstatSync(from) } catch { return { ok: false, reason: 'source no longer exists' } }
    if (!stat.isDirectory()) return { ok: false, reason: 'source is not a directory' }

    if (destCounts.get(to) > 1) return { ok: false, reason: 'another approved move targets the same destination' }

    // Distinguish a true collision from a case-only rename on case-insensitive
    // filesystems — for those, renameSync handles it but only if from === to
    // ignoring case, which we've already ruled out above.
    if (fs.existsSync(to)) return { ok: false, reason: 'destination already exists' }

    return { ok: true }
  })
}

module.exports = { preflight }
