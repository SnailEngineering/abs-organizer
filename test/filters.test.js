const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { open } = require('../src/main/db')
const { FILTERS } = require('../src/main/media/audiobooks/filters')
const librariesRepo = require('../src/main/db/repo/libraries')
const scansRepo = require('../src/main/db/repo/scans')
const repo = require('../src/main/db/repo/items')

// The repo takes the media type's filters rather than importing a list of its
// own. These fixtures are audiobooks, so that is the list handed in — every
// assertion below is unchanged.
const itemsRepo = {
  ...repo,
  counts: (db, scanId) => repo.counts(db, scanId, FILTERS),
  page: (db, scanId, options = {}) => repo.page(db, scanId, { ...options, filters: FILTERS }),
}

// The filters moved from JS predicates in the renderer to SQL fragments in the
// main process. This file holds the *old* implementation, copied verbatim, and
// asserts the SQL agrees with it on a library built to hit every branch. If a
// filter ever drifts, this is what catches it.

// --- the previous implementation, from LibraryView.jsx -------------------

const BAD_STRUCTURE = new Set(['ep_export', 'flat_books', 'anomaly', 'deep_nesting'])

function matchFilter(book, id) {
  if (id === 'all') return true
  if (id === 'issues') return book.issues?.length > 0
  if (id === 'location') return !!(book.diff?.author || book.diff?.series)
  if (id === 'title_differs') return !!book.cosmetic && !!book.diff?.title
  if (id === 'number_style') return !!book.cosmetic && !book.diff?.title && !!book.diff?.padding
  if (id === 'pending') return !!book.pending
  if (id === 'no_match') return !book.pending && !book.metadata
  if (id === 'bad_structure') return book.issues?.some(i => BAD_STRUCTURE.has(i.code))
  return book.issues?.some(i => i.code === id)
}

function jsCounts(books) {
  const c = Object.fromEntries(FILTERS.map(f => [f.id, 0]))
  c.all = books.length
  for (const b of books) {
    if (b.issues?.length > 0) c.issues++
    if (b.pending) c.pending++
    else if (!b.metadata) c.no_match++
    if (b.diff?.author || b.diff?.series) c.location++
    if (b.cosmetic && b.diff?.title) c.title_differs++
    if (b.cosmetic && !b.diff?.title && b.diff?.padding) c.number_style++
    let countedBadStructure = false
    for (const issue of (b.issues ?? [])) {
      if (BAD_STRUCTURE.has(issue.code)) {
        if (!countedBadStructure) { c.bad_structure++; countedBadStructure = true }
      } else if (c[issue.code] !== undefined) {
        c[issue.code]++
      }
    }
  }
  return c
}

function searchText(book) {
  const m = book.metadata
  return [book.relativePath, book.folderName, m?.title, m?.seriesName, ...(m?.authors ?? [])]
    .filter(Boolean).join(' ').toLowerCase()
}

// --- a library built to hit every branch ---------------------------------

const issue = (code, severity = 'warning') => ({ code, severity, label: code })
const diff = (parts = {}) => ({
  author: false, series: false, number: false, padding: false, asin: false, title: false,
  changed: true, structural: false, cosmetic: false, ...parts,
})

const meta = (title, author, series = null) => ({
  asin: null, title, authors: [author], seriesName: series, seriesPosition: null,
})

const BOOKS = [
  { rel: 'Brandon Sanderson/Warbreaker [B003EZYDBO]', metadata: meta('Warbreaker', 'Brandon Sanderson') },
  { rel: 'Unlooked/Up Yet', pending: true },
  { rel: 'Nobody/Knows This One', metadata: null },
  {
    rel: 'Books/Galaxy in Flames [B076B516QM]',
    metadata: meta('Galaxy in Flames', 'Ben Counter', 'The Horus Heresy'),
    diff: diff({ author: true, structural: true }),
    proposed: 'Ben Counter/The Horus Heresy/03 - Galaxy in Flames [B076B516QM]',
    structural: true, confidence: 1,
    issues: [issue('flat_books', 'error'), issue('missing_asin')],
  },
  {
    rel: 'Wrong Person/The Way of Kings',
    metadata: meta('The Way of Kings', 'Brandon Sanderson', 'The Stormlight Archive'),
    diff: diff({ author: true, series: true, structural: true }),
    proposed: 'Brandon Sanderson/The Stormlight Archive/01 - The Way of Kings',
    structural: true, confidence: 0.95,
    issues: [issue('wrong_author'), issue('needs_number')],
  },
  {
    rel: 'Neil Gaiman & Terry Pratchett/Good Omens',
    metadata: meta('Good Omens', 'Neil Gaiman'),
    diff: diff({ author: true, structural: true }),
    proposed: 'Neil Gaiman/Good Omens',
    structural: true, confidence: 0.8,
    issues: [issue('multi_author')],
  },
  {
    rel: 'Will Wight/Cradle/Bloodline',
    metadata: meta('Bloodline', 'Will Wight', 'Cradle'),
    diff: diff({ number: true, structural: true }),
    proposed: 'Will Wight/Cradle/09 - Bloodline',
    structural: true, confidence: 1,
    issues: [issue('needs_number')],
  },
  {
    rel: 'Will Wight/Cradle/03 - Blackflame',
    metadata: meta('Blackflame', 'Will Wight', 'Cradle'),
    diff: diff({ number: true, structural: true }),
    proposed: 'Will Wight/Cradle/04 - Blackflame',
    structural: true, confidence: 1,
    issues: [issue('wrong_number')],
  },
  {
    rel: "Brent Weeks/Shadow's Edge [B002V8DLIM]",
    metadata: meta("Shadow's Edge", 'Brent Weeks', 'Night Angel'),
    diff: diff({ series: true, structural: true }),
    proposed: "Brent Weeks/Night Angel/02 - Shadow's Edge [B002V8DLIM]",
    structural: true, confidence: 1,
    issues: [issue('root_level_series_book')],
  },
  {
    rel: 'StarTrekTheEugenicsWarsVolume2_ep6',
    metadata: null,
    issues: [issue('ep_export', 'error'), issue('anomaly')],
  },
  { rel: 'theemporersblades', metadata: null, issues: [issue('anomaly')] },
  { rel: 'A/B/C/D/E/Too Deep', metadata: null, issues: [issue('deep_nesting')] },
  {
    rel: 'Books/Warbreaker',
    metadata: meta('Warbreaker', 'Brandon Sanderson'),
    diff: diff({ author: true, structural: true }),
    proposed: 'Brandon Sanderson/Warbreaker',
    structural: true, confidence: 1,
    issues: [issue('duplicate', 'error'), issue('flat_books', 'error')],
  },
  {
    rel: 'Patrick Rothfuss/The Name of the Wind',
    metadata: meta('The Name of the Wind: Kingkiller Chronicle, Day One', 'Patrick Rothfuss'),
    diff: diff({ title: true, cosmetic: true }),
    proposed: 'Patrick Rothfuss/The Name of the Wind - Kingkiller Chronicle, Day One',
    cosmetic: true, confidence: 1,
  },
  {
    rel: 'Rachel Aaron/Heartstrikers/1 - Nice Dragons Finish Last',
    metadata: meta('Nice Dragons Finish Last', 'Rachel Aaron', 'Heartstrikers'),
    diff: diff({ padding: true, cosmetic: true }),
    proposed: 'Rachel Aaron/Heartstrikers/01 - Nice Dragons Finish Last',
    cosmetic: true, confidence: 1,
  },
]

function asBook(b) {
  return {
    relativePath: b.rel,
    folderName: b.rel.split('/').pop(),
    metadata: b.metadata ?? null,
    diff: b.diff ?? null,
    structural: !!b.structural,
    cosmetic: !!b.cosmetic,
    pending: !!b.pending,
    issues: b.issues ?? [],
  }
}

function asRecord(b) {
  return {
    relPath: b.rel,
    name: b.rel.split('/').pop(),
    depth: b.rel.split('/').length - 1,
    kind: 'folder',
    metadata: b.metadata ?? null,
    diff: b.diff ?? null,
    proposedRelPath: b.proposed ?? null,
    structural: !!b.structural,
    cosmetic: !!b.cosmetic,
    pending: !!b.pending,
    confidence: b.confidence ?? 0,
    issues: b.issues ?? [],
  }
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-filters-'))
  const db = open(path.join(dir, 'snail-wrangler.db'))
  const library = librariesRepo.ensure(db, { mediaType: 'audiobooks', name: 'L', rootPath: '/lib' })
  const scanId = scansRepo.start(db, library.id, { status: 'done', discovered: BOOKS.length })
  itemsRepo.insertMany(db, { libraryId: library.id, scanId, items: BOOKS.map(asRecord) })
  return { db, scanId, books: BOOKS.map(asBook) }
}

// --- the comparison ------------------------------------------------------

test('filters: every filter selects exactly what the old JS predicate did', () => {
  const { db, scanId, books } = fixture()

  for (const filter of FILTERS) {
    const expected = books.filter(b => matchFilter(b, filter.id)).map(b => b.relativePath).sort()
    const actual = itemsRepo.page(db, scanId, { filter: filter.id, limit: 1000 })
      .items.map(i => i.relPath).sort()
    assert.deepEqual(actual, expected, `filter "${filter.id}" selects a different set`)
  }
  db.close()
})

test('filters: every tab count matches the old counting pass', () => {
  const { db, scanId, books } = fixture()
  assert.deepEqual(itemsRepo.counts(db, scanId), jsCounts(books))
  db.close()
})

test('filters: a count always equals the size of the list it opens', () => {
  const { db, scanId } = fixture()
  const counts = itemsRepo.counts(db, scanId)
  for (const filter of FILTERS) {
    assert.equal(
      itemsRepo.page(db, scanId, { filter: filter.id, limit: 1000 }).total,
      counts[filter.id],
      `"${filter.id}" tab count disagrees with its list`
    )
  }
  db.close()
})

test('filters: a book with two bad-structure codes is counted once', () => {
  const { db, scanId } = fixture()
  const counts = itemsRepo.counts(db, scanId)
  const rels = itemsRepo.page(db, scanId, { filter: 'bad_structure', limit: 100 }).items.map(i => i.relPath)
  assert.ok(rels.includes('StarTrekTheEugenicsWarsVolume2_ep6'), 'the ep_export + anomaly book is in the list')
  assert.equal(counts.bad_structure, rels.length)
  db.close()
})

// --- search --------------------------------------------------------------

test('filters: search matches path, folder name, title, series and author', () => {
  const { db, scanId, books } = fixture()
  for (const query of ['sanderson', 'cradle', 'kingkiller', 'ep6', 'warbreaker', 'horus', '%', '_']) {
    const expected = books
      .filter(b => matchFilter(b, 'all') && searchText(b).includes(query))
      .map(b => b.relativePath).sort()
    const actual = itemsRepo.page(db, scanId, { filter: 'all', query, limit: 1000 })
      .items.map(i => i.relPath).sort()
    assert.deepEqual(actual, expected, `search "${query}" finds a different set`)
  }
  db.close()
})

test('filters: search combines with the active filter', () => {
  const { db, scanId } = fixture()
  const { items } = itemsRepo.page(db, scanId, { filter: 'bad_structure', query: 'deep', limit: 100 })
  assert.deepEqual(items.map(i => i.relPath), ['A/B/C/D/E/Too Deep'])
  db.close()
})

test('filters: a wildcard typed into the search box is searched for literally', () => {
  // Unescaped, LIKE would read these as "match anything" and the search box
  // would quietly stop filtering.
  const { db, scanId } = fixture()
  assert.equal(itemsRepo.page(db, scanId, { filter: 'all', query: '%', limit: 100 }).total, 0, 'nothing holds a percent sign')
  assert.deepEqual(
    itemsRepo.page(db, scanId, { filter: 'all', query: '_', limit: 100 }).items.map(i => i.relPath),
    ['StarTrekTheEugenicsWarsVolume2_ep6'],
    'only the one folder with a literal underscore'
  )
  db.close()
})

// --- paging --------------------------------------------------------------

test('filters: a page is a window onto the same order the list has always used', () => {
  const { db, scanId, books } = fixture()
  const all = books.map(b => b.relativePath).sort()

  const first = itemsRepo.page(db, scanId, { filter: 'all', limit: 5, offset: 0 })
  const second = itemsRepo.page(db, scanId, { filter: 'all', limit: 5, offset: 5 })

  assert.equal(first.total, all.length)
  assert.deepEqual(first.items.map(i => i.relPath), all.slice(0, 5))
  assert.deepEqual(second.items.map(i => i.relPath), all.slice(5, 10))
  db.close()
})

test('filters: an offset past the end is an empty page, not an error', () => {
  const { db, scanId } = fixture()
  const page = itemsRepo.page(db, scanId, { filter: 'all', limit: 10, offset: 999 })
  assert.deepEqual(page.items, [])
  assert.equal(page.total, BOOKS.length)
  db.close()
})
