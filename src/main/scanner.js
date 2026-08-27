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

async function scan(libraryPath, { detectItem, strayFiles, options = {}, onProgress } = {}) {
  if (typeof detectItem !== 'function') {
    throw new Error('scan needs the media type\'s detectItem')
  }

  const items = []
  const skipped = []
  const stack = [{ dirPath: libraryPath, depth: 0 }]
  let visited = 0

  const skip = (dirPath, reason) =>
    skipped.push({ path: dirPath, relativePath: path.relative(libraryPath, dirPath), reason })

  while (stack.length > 0) {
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
    // folder that merely holds things. A type may have something to say about
    // the files loose in it: a film outside any folder of its own is real, and
    // is either an item in its own right or something to report, which is the
    // type's call and may depend on the library's settings.
    if (strayFiles) {
      for (const stray of strayFiles({ dir: dirPath, entries, options }) ?? []) {
        const strayPath = path.join(dirPath, stray.name)
        if (stray.kind === 'item') items.push(makeItem(libraryPath, strayPath, { ...stray.fields, kind: 'file' }))
        else skip(strayPath, stray.reason)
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
