const test = require('node:test')
const assert = require('node:assert/strict')

let findDuplicates, duplicateInfoFor, duplicateKey
test.before(async () => {
  ;({ findDuplicates, duplicateInfoFor, duplicateKey } = await import('../src/shared/duplicates.mjs'))
})

function book(over = {}) {
  return {
    path: `/lib/${over.relativePath ?? 'x'}`,
    relativePath: over.relativePath ?? 'x',
    asin: null,
    pending: false,
    metadata: null,
    diff: null,
    ...over,
    path: `/lib/${over.relativePath ?? 'x'}`,
  }
}

const meta = (asin, title, author) => ({ asin, title, authors: [author] })
const diff = over => ({ changed: true, author: false, series: false, number: false, asin: false, title: false, ...over })

test('duplicateKey: prefers the Audible ID', () => {
  assert.equal(duplicateKey(book({ metadata: meta('B001', 'T', 'A') })), 'asin:B001')
  assert.equal(duplicateKey(book({ asin: 'B002' })), 'asin:B002')
})

test('duplicateKey: falls back to title and author', () => {
  assert.equal(
    duplicateKey(book({ metadata: meta(null, "The Emperor's Blades", 'Brian Staveley') })),
    'ta:brianstaveley:theemperorsblades'
  )
})

test('duplicateKey: is null without enough to identify the book', () => {
  assert.equal(duplicateKey(book({})), null)
  assert.equal(duplicateKey(book({ metadata: meta(null, 'Title', null) })), null)
})

test('findDuplicates: a book held once is not a duplicate', () => {
  const groups = findDuplicates([
    book({ relativePath: 'A/One', metadata: meta('B001', 'One', 'A') }),
    book({ relativePath: 'A/Two', metadata: meta('B002', 'Two', 'A') }),
  ])
  assert.equal(groups.size, 0)
})

test('findDuplicates: two copies of one ASIN group together', () => {
  const groups = findDuplicates([
    book({ relativePath: 'Books/One [B001]', metadata: meta('B001', 'One', 'A') }),
    book({ relativePath: 'A/One [B001]', metadata: meta('B001', 'One', 'A') }),
  ])
  assert.equal(groups.size, 1)
  assert.equal([...groups.values()][0].books.length, 2)
})

test('findDuplicates: suggests the copy closest to where it belongs', () => {
  const messy = book({ relativePath: 'Books/One [B001]', metadata: meta('B001', 'One', 'A'), diff: diff({ author: true, series: true }) })
  const tidy = book({ relativePath: 'A/One [B001]', metadata: meta('B001', 'One', 'A'), diff: { changed: false } })
  const groups = findDuplicates([messy, tidy])
  assert.equal([...groups.values()][0].suggested, tidy.path)
})

test('findDuplicates: books still being looked up are not grouped', () => {
  const groups = findDuplicates([
    book({ relativePath: 'a', pending: true }),
    book({ relativePath: 'b', pending: true }),
  ])
  assert.equal(groups.size, 0)
})

test('duplicateInfoFor: exactly one copy is the keeper, and the choice can be overridden', () => {
  const messy = book({ relativePath: 'Books/One [B001]', metadata: meta('B001', 'One', 'A'), diff: diff({ author: true }) })
  const tidy = book({ relativePath: 'A/One [B001]', metadata: meta('B001', 'One', 'A'), diff: { changed: false } })
  const groups = findDuplicates([messy, tidy])

  const auto = [messy, tidy].map(b => duplicateInfoFor(b, groups, new Map()))
  assert.deepEqual(auto.map(i => i.isKeeper), [false, true])
  assert.equal(auto[0].count, 2)
  assert.deepEqual(auto[0].others.map(o => o.path), [tidy.path])

  const chosen = new Map([['asin:B001', messy.path]])
  const overridden = [messy, tidy].map(b => duplicateInfoFor(b, groups, chosen))
  assert.deepEqual(overridden.map(i => i.isKeeper), [true, false])
})

test('duplicateInfoFor: returns null for a book with no duplicates', () => {
  const only = book({ relativePath: 'A/One [B001]', metadata: meta('B001', 'One', 'A') })
  assert.equal(duplicateInfoFor(only, findDuplicates([only]), new Map()), null)
})
