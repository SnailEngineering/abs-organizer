// A film's subtitles, `.nfo`, artwork and chapter files share its name and
// differ only in what follows it:
//
//   Inception (2010).mkv
//   Inception (2010).en.srt
//   Inception (2010).nfo
//   Inception (2010)-poster.jpg
//
// They have to move and rename *with* it. A media server matched them to the
// film by name, so renaming the film alone silently orphans every one of them
// — a partial rename leaves a library worse than it found it, which is why the
// executor treats the whole set as a single operation and rolls back rather
// than leaving half of it done.
//
// Nothing here knows what a subtitle is. Which files belong to an item is the
// media type's answer, given as names; this is the rule for what they are
// called afterwards. Shared between the main process and the renderer so that
// preflight, the executor, undo and the review screen cannot disagree about
// which files a move touches or what they end up called.

export // Path handling, without `node:path`. This module is shared with the renderer,
// which is sandboxed and has no Node builtins — and the same rule has to apply
// on both sides or the review screen would promise a rename the executor does
// not perform. The separator is taken from the input rather than from the
// platform, so an absolute Windows path comes back with backslashes and a
// library-relative one comes back as it went in.
const lastSep = p => Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
const dirOf = p => (lastSep(p) < 0 ? '' : p.slice(0, lastSep(p)))
const baseOf = p => (lastSep(p) < 0 ? p : p.slice(lastSep(p) + 1))
const sepOf = p => (p.includes('\\') && !p.includes('/') ? '\\' : '/')
const joinIn = (dir, name, sep) => (dir ? `${dir}${sep}${name}` : name)

// The name without its extension. A leading dot is part of the name, not an
// extension, so ".nfo" is its own stem.
export function stemOf(name) {
  const dot = String(name ?? '').lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : String(name ?? '')
}

// Every rename one file item implies, the primary first.
//
// `sidecars` are file names — not paths — sitting in the same directory as the
// primary, each beginning with its stem. One that does not is left alone
// rather than guessed at: renaming a file we cannot account for is worse than
// leaving it where it is.
export function fileMoves({ from, to, sidecars = [] }) {
  if (!from || !to) return from ? [{ from, to }] : []

  const fromDir = dirOf(from)
  const toDir = dirOf(to)
  const fromStem = stemOf(baseOf(from))
  const toStem = stemOf(baseOf(to))

  const moves = [{ from, to }]
  for (const name of sidecars) {
    if (!name || !fromStem || !name.startsWith(fromStem)) continue
    moves.push({
      from: joinIn(fromDir, name, sepOf(from)),
      to: joinIn(toDir, `${toStem}${name.slice(fromStem.length)}`, sepOf(to)),
    })
  }
  return moves
}

// The files beside `primary` that belong to it: same directory, same stem, and
// not the primary itself. Handed the directory entries the scanner already
// read, so this costs no extra syscall.
export function sidecarsFor(primaryName, entries) {
  const stem = stemOf(primaryName)
  if (!stem) return []
  return entries
    .filter(e => e.isFile() && e.name !== primaryName && e.name.startsWith(stem))
    .map(e => e.name)
    .sort()
}
