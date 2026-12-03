const fsp = require('fs/promises')
const path = require('path')

// Walks a library and returns { items, skipped }. `skipped` records folders
// deliberately not treated as items so the UI can say what was left out rather
// than silently dropping it.
//
// The walk is asynchronous and iterative. It was recursive and synchronous,
// which pinned the main process for the whole traversal — on a library of any
// size over a network mount that is a window that will not repaint, right at
// the point the app has just told the user it is working.
//
// Nothing here knows what it is looking at. "Is this folder an item?" is the
// media type's question, answered by its `detectItem`; the walk, the depth
// guard, the skip reporting and the progress callback are shared.

// How deep below the library root to look.
const MAX_DEPTH = 5

async function readDir(dirPath) {
  try {
    return await fsp.readdir(dirPath, { withFileTypes: true })
  } catch {
    return null
  }
}

function makeItem(rootPath, dirPath, fields = {}) {
  const relativePath = path.relative(rootPath, dirPath)
  const segments = relativePath.split(path.sep)
  return {
    path: dirPath,
    relativePath,
    depth: segments.length - 1,
    segments,
    folderName: path.basename(dirPath),
    ...fields,
  }
}

// `startAt` walks one folder of the library rather than all of it — a partial
// scan. It is relative to the root, and everything found is still described
// relative to the root at its true depth, so a folder walked on its own is
// indistinguishable from the same folder reached by walking from the top.
//
// `isCancelled` stops the walk between folders. What it found so far is
// returned, and is only part of the library — the caller must not store it as
// if it were the whole.
async function scan(libraryPath, { detectItem, filesIn, options = {}, onProgress, isCancelled, startAt = null } = {}) {
  if (typeof detectItem !== 'function') {
    throw new Error('scan needs the media type\'s detectItem')
  }

  const items = []
  const skipped = []
  const stack = startAt
    ? [{ dirPath: path.join(libraryPath, startAt), depth: startAt.split(path.sep).length }]
    : [{ dirPath: libraryPath, depth: 0 }]
  let visited = 0

  const skip = (dirPath, reason) =>
    skipped.push({ path: dirPath, relativePath: path.relative(libraryPath, dirPath), reason })

  while (stack.length > 0) {
    if (isCancelled?.()) break
    const { dirPath, depth } = stack.pop()
    const entries = await readDir(dirPath)

    visited++
    if (onProgress && visited % 50 === 0) {
      onProgress({ visited, found: items.length, current: path.relative(libraryPath, dirPath) })
    }

    if (entries === null) {
      if (depth > 0) skip(dirPath, 'unreadable')
      continue
    }

    const subdirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'))

    // The library root is never an item in its own right.
    if (depth > 0) {
      const verdict = await detectItem({ dir: dirPath, entries, subdirs, depth, readDir })
      if (verdict?.kind === 'item') {
        items.push(makeItem(libraryPath, dirPath, verdict.fields))
        continue
      }
      if (verdict?.kind === 'skip') {
        skip(dirPath, verdict.reason)
        continue
      }
    }

    // Not an item and not skipped, so the walk goes on — which makes this a
    // folder that merely holds things. What those things are may still matter:
    // a television episode *is* a file, and a film sitting loose in a movie
    // library is one too. A type says which of the files here are items in
    // their own right and which are only worth reporting, and may answer
    // differently depending on the library's settings.
    if (filesIn) {
      for (const entry of filesIn({ dir: dirPath, entries, depth, options }) ?? []) {
        const entryPath = path.join(dirPath, entry.name)
        if (entry.kind === 'item') items.push(makeItem(libraryPath, entryPath, { ...entry.fields, kind: 'file' }))
        else skip(entryPath, entry.reason)
      }
    }

    if (depth >= MAX_DEPTH) {
      skip(dirPath, `nested deeper than ${MAX_DEPTH} levels`)
      continue
    }

    for (const subdir of subdirs) {
      stack.push({ dirPath: path.join(dirPath, subdir.name), depth: depth + 1 })
    }
  }

  items.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  skipped.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  return { items, skipped }
}

module.exports = { scan, MAX_DEPTH }
