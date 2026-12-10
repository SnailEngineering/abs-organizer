const fs = require('fs')
const path = require('path')
const { isInsideRoot } = require('./paths')
const { fileMoves } = require('../shared/sidecars.mjs')

// Validate a batch of proposed moves against the saved scan and disk state
// before any fs op runs. Returns results parallel to the input: passing items
// have { ok: true }, failures have { ok: false, reason }. The caller skips
// failures and moves the rest.
//
// Every check here is media-agnostic but two, and both are asked of the media
// type rather than assumed: whether a directory on the destination path is
// itself an item, and whether this type renames files at all. The file reading
// stays here; the rules come from the type.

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

// True when two paths name the same thing on disk. On a case-insensitive
// volume "brandon sanderson" and "Brandon Sanderson" both exist and are one
// directory, so a rename that only changes case would otherwise be rejected as
// a collision with itself — and fixing capitalisation is exactly the kind of
// tidying this tool is for.
//
// It is the only thing standing between a rename and something it would
// overwrite — POSIX rename(2) replaces a file without a word — so it says
// "same" only when it has to. The two paths must differ by nothing but case
// (or Unicode normalisation, which macOS volumes also ignore): two hard links
// share an inode and are still two names, and moving one onto the other
// destroys a name. And an inode of 0 is no inode at all — some network
// filesystems report it for everything — so it proves nothing.
const fold = p => path.resolve(p).normalize('NFC').toLowerCase()

function sameEntry(a, b) {
  if (fold(a) !== fold(b)) return false
  try {
    const x = fs.lstatSync(a)
    const y = fs.lstatSync(b)
    if (!x.ino || !y.ino) return false
    return x.ino === y.ino && x.dev === y.dev
  } catch {
    return false
  }
}

// A destination is taken only when something else is already sitting there.
function destinationBlocked(from, to) {
  return fs.existsSync(to) && !sameEntry(from, to)
}

// The closest directory on the way to `to` that already exists, which is what
// the move will actually land on.
function nearestExisting(to) {
  let dir = path.dirname(to)
  while (!fs.existsSync(dir)) {
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return dir
}

// rename(2) cannot cross a filesystem boundary — it fails with EXDEV rather
// than copying. Worth catching here: inside one library it means a mount point
// partway down, and the executor would only discover it halfway through a
// batch.
function crossesDevice(from, to) {
  const anchor = nearestExisting(to)
  if (!anchor) return false
  try {
    return fs.lstatSync(from).dev !== fs.statSync(anchor).dev
  } catch {
    // Not something to guess at; the executor will report it truthfully.
    return false
  }
}

// A folder move: the item is a directory and everything above its destination
// has to be a directory too, and not another item.
function checkFolder(from, to, { libraryPath, sources, isItemFolder }) {
  let stat
  try { stat = fs.lstatSync(from) } catch { return { ok: false, reason: 'source no longer exists' } }
  if (!stat.isDirectory()) return { ok: false, reason: 'source is not a directory' }

  // Moving a folder beneath itself is not a rename, it is a loop.
  if (isInsideRoot(to, from) && !sameEntry(from, to)) {
    return { ok: false, reason: 'destination is inside the source folder' }
  }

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
        return { ok: false, reason: 'destination would nest this item inside another item' }
      }
    }
  }

  if (destinationBlocked(from, to)) return { ok: false, reason: 'destination already exists' }
  if (crossesDevice(from, to)) return { ok: false, reason: 'destination is on a different filesystem' }

  return { ok: true }
}

// A file move: the item is one file plus everything named after it, and the
// whole set has to be clear before any of it runs.
//
// Deliberately *not* checked here: whether the destination's parent is itself
// an item. For a folder that would mean nesting a book inside a book; for a
// file it is the entire point — a loose film is being filed into the folder
// that becomes its item.
function checkFile(proposal, from, to, { libraryPath, capabilities }) {
  // The first of the two places `capabilities.renamesFiles` is enforced. The
  // executor asserts it again, so neither a stale renderer nor a future caller
  // can rename a file for a type that has not declared it.
  if (!capabilities.renamesFiles) {
    return { ok: false, reason: 'this media type does not rename files' }
  }

  let stat
  try { stat = fs.lstatSync(from) } catch { return { ok: false, reason: 'source no longer exists' } }
  if (!stat.isFile()) return { ok: false, reason: 'source is not a file' }

  // Renaming .mkv to .mp4 does not transcode anything; it produces a file
  // nothing can open by its name.
  if (path.extname(from).toLowerCase() !== path.extname(to).toLowerCase()) {
    return { ok: false, reason: 'the file extension would change' }
  }

  for (const ancestor of ancestorsWithin(to, libraryPath)) {
    if (fs.existsSync(ancestor) && !fs.statSync(ancestor).isDirectory()) {
      return { ok: false, reason: 'a file blocks the destination path' }
    }
  }

  // Every rename the set implies, not just the video's: a companion whose
  // destination is taken would fail halfway through and be rolled back, which
  // is a worse way to find out.
  for (const move of fileMoves({ from, to, sidecars: proposal.sidecars })) {
    // A subtitle's name is the film's plus its language and flags, so it can
    // be the one that does not fit.
    const overlong = overlongName(move.to, libraryPath)
    if (overlong) return tooLong(overlong)
    if (!fs.existsSync(move.from)) {
      return { ok: false, reason: `${path.basename(move.from)} is no longer there` }
    }
    if (destinationBlocked(move.from, move.to)) {
      return { ok: false, reason: `destination already exists: ${path.basename(move.to)}` }
    }
  }

  if (crossesDevice(from, to)) return { ok: false, reason: 'destination is on a different filesystem' }

  return { ok: true }
}

// The longest name one folder or file can have: 255 bytes of UTF-8 on APFS,
// ext4, Btrfs and the SMB shares a NAS exports. A long title with a subtitle,
// an edition and an id can pass it, and the rename then fails with
// ENAMETOOLONG halfway through a batch. Asked here instead, of every segment
// the move would create, in bytes rather than characters, since a title in
// Japanese is three bytes a character.
const MAX_NAME_BYTES = 255

function overlongName(to, libraryPath) {
  const relative = path.relative(libraryPath, to)
  return relative.split(path.sep).find(segment => Buffer.byteLength(segment, 'utf8') > MAX_NAME_BYTES) ?? null
}

const tooLong = name => ({
  ok: false,
  reason: `name is too long for the filesystem (${Buffer.byteLength(name, 'utf8')} bytes, the limit is ${MAX_NAME_BYTES}): ${name.slice(0, 60)}…`,
})

function preflight(approved, trusted, libraryPath, { looksLikeItemFolder, capabilities = {} } = {}) {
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

    if (destCounts.get(to) > 1) return { ok: false, reason: 'another approved move targets the same destination' }

    const overlong = overlongName(to, libraryPath)
    if (overlong) return tooLong(overlong)

    // What an item *is* decides which checks apply. The kind comes from the
    // scan, not from the caller's say-so about a path.
    return known.kind === 'file'
      ? checkFile(known, from, to, { libraryPath, capabilities })
      : checkFolder(from, to, { libraryPath, sources, isItemFolder })
  })
}

module.exports = { preflight, sameEntry, MAX_NAME_BYTES }
