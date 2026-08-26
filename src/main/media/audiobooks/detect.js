const path = require('path')
const { extractAsin, ASIN_BODY } = require('./asin')

// What makes a folder an audiobook. The shared scanner walks the tree, guards
// the depth and reports what it skipped; this answers the one question that
// differs per media type.

const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4b', '.m4a', '.mp4', '.aac', '.ogg', '.flac', '.wav', '.opus'])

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
const BOOK_SHAPED_RE = new RegExp(`\\[${ASIN_BODY}\\]|^\\d+(?:\\.\\d+)?\\s*-\\s+\\S`, 'i')

function isDiscPartName(name) {
  return DISC_PART_RE.test(name.trim())
}

function hasAudioFile(entries) {
  return entries.some(e => e.isFile() && AUDIO_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
}

// True when a folder holds audio directly — the same question preflight asks
// of a destination's ancestors, to be sure a book is not about to be moved
// inside another book.
function looksLikeItemFolder(entries) {
  return hasAudioFile(entries)
}

// True when every subdirectory looks like a part of one audiobook and at
// least one of them actually holds audio. Requiring audio keeps a genuine
// series folder that happens to use numeric names from being swallowed.
async function isDiscSet(dir, subdirs, readDir) {
  if (subdirs.length === 0) return false
  if (subdirs.some(d => BOOK_SHAPED_RE.test(d.name))) return false
  if (!subdirs.every(d => isDiscPartName(d.name))) return false
  for (const d of subdirs) {
    const entries = await readDir(path.join(dir, d.name))
    if (entries !== null && hasAudioFile(entries)) return true
  }
  return false
}

// One folder, one verdict: `item` (with the fields only this type knows how to
// read off the name), `skip` with a reason the UI can report, or `recurse`.
//
// Takes one named-argument object rather than the plan's four positionals so
// the scanner can hand over its own `readDir` — the walk swallows unreadable
// directories in one place and a media type should not have to repeat that.
async function detectItem({ dir, entries, subdirs, readDir }) {
  const asin = extractAsin(path.basename(dir))

  // Audio sitting directly in this folder makes it the book, whatever else it
  // contains.
  if (hasAudioFile(entries)) {
    return { kind: 'item', fields: { asin } }
  }

  // No audio here, but the children are the discs of one book.
  if (await isDiscSet(dir, subdirs, readDir)) {
    return { kind: 'item', fields: { asin, multiDisc: true, discCount: subdirs.length } }
  }

  // Nothing below and no audio: an empty folder, or one holding only artwork
  // or stray metadata. These were once counted as books, which meant lookups
  // and proposals for things that are not books.
  if (subdirs.length === 0) {
    return { kind: 'skip', reason: 'no audio files' }
  }

  return { kind: 'recurse' }
}

module.exports = { detectItem, looksLikeItemFolder, isDiscPartName, AUDIO_EXTENSIONS }
