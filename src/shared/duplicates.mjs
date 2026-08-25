// Group books that are the same title held in more than one place.
//
// The classifier flags duplicates, but flagging was all that happened: both
// copies were given the same proposed destination, so approving them sent two
// moves to one path and preflight rejected both with "another approved move
// targets the same destination". The user was told there was a problem and
// given no way to act on it.
//
// Grouping picks one copy to act on and stands the others down, so a
// duplicate becomes a decision — which copy to keep — rather than a dead end.

function normalizeTitle(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

// Identity of the *book*, not of the folder. An Audible ID is definitive;
// otherwise fall back to title and author, which catches the same book filed
// twice under different folder names.
export function duplicateKey(book) {
  const asin = book.metadata?.asin || book.asin
  if (asin) return `asin:${asin}`
  const title = normalizeTitle(book.metadata?.title)
  const author = normalizeTitle(book.metadata?.authors?.[0])
  if (!title || !author) return null
  return `ta:${author}:${title}`
}

// How many path components a copy would have to change to be correct. The
// copy already closest to where it belongs is the sensible one to keep.
function distanceFromCorrect(book) {
  if (!book.diff) return 99
  if (!book.diff.changed) return 0
  return ['author', 'series', 'number', 'asin', 'title']
    .filter(k => book.diff[k]).length
}

// Deterministic ordering so the same library always suggests the same copy:
// closest to correct first, then the deeper path (more organised), then
// alphabetical.
function rank(a, b) {
  const da = distanceFromCorrect(a)
  const db = distanceFromCorrect(b)
  if (da !== db) return da - db
  const sa = a.relativePath.split(/[\\/]/).length
  const sb = b.relativePath.split(/[\\/]/).length
  if (sa !== sb) return sb - sa
  return a.relativePath.localeCompare(b.relativePath)
}

// Returns a Map of key -> { key, books, suggested } for keys held more than
// once. Books still being looked up are excluded: a pending record has no
// metadata yet and would group everything unresolved together.
export function findDuplicates(books) {
  const byKey = new Map()
  for (const book of books) {
    if (book.pending) continue
    const key = duplicateKey(book)
    if (!key) continue
    const list = byKey.get(key) ?? []
    list.push(book)
    byKey.set(key, list)
  }

  const groups = new Map()
  for (const [key, list] of byKey) {
    if (list.length < 2) continue
    const sorted = [...list].sort(rank)
    groups.set(key, { key, books: sorted, suggested: sorted[0].path })
  }
  return groups
}

// Per-book view of the grouping, for rendering. `chosen` is the user's
// override map of key -> path; anything unset falls back to the suggestion.
export function duplicateInfoFor(book, groups, chosen) {
  const key = duplicateKey(book)
  if (!key) return null
  const group = groups.get(key)
  if (!group) return null
  const keepPath = chosen?.get(key) ?? group.suggested
  return {
    key,
    count: group.books.length,
    isKeeper: book.path === keepPath,
    keepPath,
    others: group.books.filter(b => b.path !== book.path),
  }
}
