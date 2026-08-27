const path = require('path')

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
// called afterwards, shared so that preflight, the executor, undo and the
// review screen cannot disagree about it.

function stemOf(name) {
  const ext = path.extname(name)
  return ext ? name.slice(0, -ext.length) : name
}

// Every rename one file item implies, the primary first.
//
// `sidecars` are file names — not paths — sitting in the same directory as the
// primary, each beginning with its stem. One that does not is left alone
// rather than guessed at: renaming a file we cannot account for is worse than
// leaving it where it is.
function fileMoves({ from, to, sidecars = [] }) {
  if (!from || !to) return from ? [{ from, to }] : []

  const fromDir = path.dirname(from)
  const toDir = path.dirname(to)
  const fromStem = stemOf(path.basename(from))
  const toStem = stemOf(path.basename(to))

  const moves = [{ from, to }]
  for (const name of sidecars) {
    if (!name || !fromStem || !name.startsWith(fromStem)) continue
    moves.push({
      from: path.join(fromDir, name),
      to: path.join(toDir, `${toStem}${name.slice(fromStem.length)}`),
    })
  }
  return moves
}

// The files beside `primary` that belong to it: same directory, same stem, and
// not the primary itself. Handed the directory entries the scanner already
// read, so this costs no extra syscall.
function sidecarsFor(primaryName, entries) {
  const stem = stemOf(primaryName)
  if (!stem) return []
  return entries
    .filter(e => e.isFile() && e.name !== primaryName && e.name.startsWith(stem))
    .map(e => e.name)
    .sort()
}

module.exports = { fileMoves, sidecarsFor, stemOf }
