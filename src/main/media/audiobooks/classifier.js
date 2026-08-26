const { hasSeriesNumber } = require('../../structure')

// A trailing " (1)" is what a filesystem or a sync tool adds when it collides
// with an existing name. Anchoring `_ep#` strictly to the end of the string
// meant those copies missed the rule entirely and fell through to `anomaly`.
const EP_EXPORT_RE = /_ep\d+\s*(\(\d+\))?$/i

// A name is unreadable when its word boundaries are gone — the CamelCase and
// all-lowercase run-together exports. Both tests require the absence of
// spaces: "american gods" is merely lower-cased, which is a title difference
// for metadata to settle, not a name nobody can parse.
const CAMEL_JUNCTION_RE = /[a-z][A-Z]/
const LONG_LOWER_RUN_RE = /[a-z]{8,}/

// Folders people dump books into instead of filing them under an author.
const DUMP_FOLDER_RE = /^(books?|audiobooks?|unsorted|unfiled|new|incoming|imported|downloads?|misc|temp|to ?sort)$/i

function isUnreadableName(folderName) {
  if (folderName.includes(' ')) return false
  if (CAMEL_JUNCTION_RE.test(folderName)) return true
  return folderName === folderName.toLowerCase() && LONG_LOWER_RUN_RE.test(folderName)
}

// True when a book is not sitting under an author folder at all: either
// directly at the library root, or inside a generic dump folder.
function isNotInAuthorFolder(folder) {
  const segments = folder.segments ?? []
  const depth = segments.length - 1
  if (depth === 0) return true
  const parentName = segments[segments.length - 2] ?? ''
  return depth === 1 && DUMP_FOLDER_RE.test(parentName)
}

// The single most notable thing about a folder. Location problems are also
// reported separately via `notInAuthorFolder`, so a book can be both an old
// export and misfiled without one label hiding the other.
function classify(folder) {
  const { folderName, segments } = folder
  const depth = segments.length - 1

  if (EP_EXPORT_RE.test(folderName)) return 'ep_export'
  if (isUnreadableName(folderName)) return 'anomaly'
  if (isNotInAuthorFolder(folder)) return 'flat_books'

  if (depth === 2) {
    return hasSeriesNumber(folderName) ? 'clean' : 'needs_number'
  }

  // author/book. A missing Audible ID used to make this an `anomaly` — the
  // comment said "until metadata can confirm", but nothing ever downgraded it
  // once metadata arrived, so a placeholder became the verdict on every
  // normally-named book without an ID in its folder name. Metadata answers
  // the question properly now: the structural diff reports whether the book
  // is actually misplaced, and a missing ID is already its own issue.
  if (depth === 1) return 'clean'

  // Deeper than author/series/book. Genuinely irregular, and not something a
  // name-parsing problem explains.
  if (depth > 2) return 'deep_nesting'

  return 'clean'
}

function classifyAll(folders) {
  const asinIndex = new Map()

  for (const folder of folders) {
    if (folder.asin) {
      const list = asinIndex.get(folder.asin) ?? []
      list.push(folder)
      asinIndex.set(folder.asin, list)
    }
  }

  return folders.map(folder => {
    const notInAuthorFolder = isNotInAuthorFolder(folder)
    if (folder.asin && (asinIndex.get(folder.asin)?.length ?? 0) > 1) {
      return { ...folder, classification: 'duplicate', notInAuthorFolder }
    }
    return { ...folder, classification: classify(folder), notInAuthorFolder }
  })
}

module.exports = { classify, classifyAll, isNotInAuthorFolder, isUnreadableName }
