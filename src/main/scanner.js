const fsp = require('fs/promises')
const path = require('path')

const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4b', '.m4a', '.mp4', '.aac', '.ogg', '.flac', '.wav', '.opus'])
const ASIN_RE = /\[([B][A-Z0-9]{9})\]/

// How deep below the library root to look for book folders.
const MAX_DEPTH = 5

// Folder names used for the parts of a single audiobook. A book split across
// discs must be recognised as one book: moving `CD1` and `CD2` to separate
// destinations tears the book in half, and repairing that by hand means
// touching files inside a book folder, which is the one thing this tool
// promises never to do.
//
// `book` is deliberately not in this list. "Book 1" / "Book 2" as siblings is
// far more often a shelf of separate books than one book split in two, and
// mistaking the former for the latter collapses a whole author's works into a
// single entry — books vanish from the review list without a word, which is
// worse than the split this detection exists to prevent.
const DISC_PART_RE = new RegExp(
  '^(?:' +
    '(?:cd|disc|disk|dvd|part|pt|vol|volume|side|tape|session|chapter|ch)' +
    '[\\s._#-]*\\d{1,3}[a-z]?' +
    '(?:\\s*(?:of|/)\\s*\\d{1,3})?' +
  '|' +
    '\\d{1,3}' +           // a bare "1" / "02" subfolder
  ')$',
  'i'
)

// A child that carries an Audible ID or a `## - Title` prefix is a book in its
// own right, whatever else its name looks like. One of those among the
// children means this folder is a shelf, not a book.
const BOOK_SHAPED_RE = /\[[B][A-Z0-9]{9}\]|^\d+(?:\.\d+)?\s*-\s+\S/

function extractAsin(name) {
  const match = name.match(ASIN_RE)
  return match ? match[1] : null
}

function isDiscPartName(name) {
  return DISC_PART_RE.test(name.trim())
}

async function readDir(dirPath) {
  try {
    return await fsp.readdir(dirPath, { withFileTypes: true })
  } catch {
    return null
  }
}

function hasAudioFile(entries) {
  return entries.some(e => e.isFile() && AUDIO_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
}

// True when every subdirectory looks like a part of one audiobook and at
// least one of them actually holds audio. Requiring audio keeps a genuine
// series folder that happens to use numeric names from being swallowed.
async function isDiscSet(dirPath, subdirs) {
  if (subdirs.length === 0) return false
  if (subdirs.some(d => BOOK_SHAPED_RE.test(d.name))) return false
  if (!subdirs.every(d => isDiscPartName(d.name))) return false
  for (const d of subdirs) {
    const entries = await readDir(path.join(dirPath, d.name))
    if (entries !== null && hasAudioFile(entries)) return true
  }
  return false
}

function makeBook(rootPath, dirPath, extra = {}) {
  const relativePath = path.relative(rootPath, dirPath)
  const segments = relativePath.split(path.sep)
  return {
    path: dirPath,
    relativePath,
    depth: segments.length - 1,
    segments,
    folderName: path.basename(dirPath),
    asin: extractAsin(path.basename(dirPath)),
    ...extra,
  }
}

// Walks the library and returns { books, skipped }. `skipped` records folders
// deliberately not treated as books so the UI can say what was left out
// rather than silently dropping it.
//
// The walk is asynchronous and iterative. It was recursive and synchronous,
// which pinned the main process for the whole traversal — on a library of any
// size over a network mount that is a window that will not repaint, right at
// the point the app has just told the user it is working.
async function scan(libraryPath, { onProgress } = {}) {
  const books = []
  const skipped = []
  const stack = [{ dirPath: libraryPath, depth: 0 }]
  let visited = 0

  while (stack.length > 0) {
    const { dirPath, depth } = stack.pop()
    const entries = await readDir(dirPath)

    visited++
    if (onProgress && visited % 50 === 0) {
      onProgress({ visited, found: books.length, current: path.relative(libraryPath, dirPath) })
    }

    if (entries === null) {
      if (depth > 0) {
        skipped.push({ path: dirPath, relativePath: path.relative(libraryPath, dirPath), reason: 'unreadable' })
      }
      continue
    }

    const subdirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'))

    if (depth > 0) {
      // Audio sitting directly in this folder makes it the book, whatever
      // else it contains.
      if (hasAudioFile(entries)) {
        books.push(makeBook(libraryPath, dirPath))
        continue
      }

      // No audio here, but the children are the discs of one book.
      if (await isDiscSet(dirPath, subdirs)) {
        books.push(makeBook(libraryPath, dirPath, { multiDisc: true, discCount: subdirs.length }))
        continue
      }

      // Nothing below and no audio: an empty folder, or one holding only
      // artwork or stray metadata. Previously these were counted as books,
      // which meant lookups and proposals for things that are not books.
      if (subdirs.length === 0) {
        skipped.push({
          path: dirPath,
          relativePath: path.relative(libraryPath, dirPath),
          reason: 'no audio files',
        })
        continue
      }
    }

    if (depth >= MAX_DEPTH) {
      skipped.push({
        path: dirPath,
        relativePath: path.relative(libraryPath, dirPath),
        reason: `nested deeper than ${MAX_DEPTH} levels`,
      })
      continue
    }

    for (const subdir of subdirs) {
      stack.push({ dirPath: path.join(dirPath, subdir.name), depth: depth + 1 })
    }
  }

  books.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  skipped.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  return { books, skipped }
}

module.exports = { scan, extractAsin, isDiscPartName, MAX_DEPTH }
