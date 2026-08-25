const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { scan, extractAsin, isDiscPartName } = require('../src/main/scanner')

function makeLibrary(spec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'abs-scan-'))
  for (const [rel, files] of Object.entries(spec)) {
    const dir = path.join(root, rel)
    fs.mkdirSync(dir, { recursive: true })
    for (const f of files) fs.writeFileSync(path.join(dir, f), '')
  }
  return root
}

async function relPaths(root) {
  const { books, skipped } = await scan(root)
  return {
    books: books.map(b => b.relativePath).sort(),
    skipped: skipped.map(s => `${s.relativePath}: ${s.reason}`).sort(),
    raw: books,
  }
}

test('extractAsin: pulls an Audible ID out of a folder name', () => {
  assert.equal(extractAsin('Warbreaker [B003EZYDBO]'), 'B003EZYDBO')
  assert.equal(extractAsin('Warbreaker'), null)
})

test('isDiscPartName: recognises the common disc namings', () => {
  for (const n of ['CD1', 'CD 2', 'Disc 1', 'Disc 1 of 3', 'Disk_02', 'Part 3', 'vol 1', '1', '02']) {
    assert.ok(isDiscPartName(n), `${n} should be a disc part`)
  }
  for (const n of ['01 - Unsouled', 'Bloodline', 'The Stormlight Archive', 'Cradle']) {
    assert.ok(!isDiscPartName(n), `${n} should not be a disc part`)
  }
})

test('scan: a book split across discs stays one book', async () => {
  // The regression this guards: CD1 and CD2 used to scan as two separate
  // books and would have been moved to two different destinations.
  const root = makeLibrary({
    'Multi Disc Book/CD1': ['1.mp3'],
    'Multi Disc Book/CD2': ['2.mp3'],
  })
  const { books, raw } = await relPaths(root)
  assert.deepEqual(books, ['Multi Disc Book'])
  assert.equal(raw[0].multiDisc, true)
  assert.equal(raw[0].discCount, 2)
})

test('scan: "Disc N of M" naming is also one book', async () => {
  const root = makeLibrary({
    'Neal Stephenson/Cryptonomicon/Disc 1 of 3': ['a.mp3'],
    'Neal Stephenson/Cryptonomicon/Disc 2 of 3': ['b.mp3'],
  })
  const { books } = await relPaths(root)
  assert.deepEqual(books, [path.join('Neal Stephenson', 'Cryptonomicon')])
})

test('scan: a series folder is not mistaken for a disc set', async () => {
  const root = makeLibrary({
    'Will Wight/Cradle/01 - Unsouled': ['a.m4b'],
    'Will Wight/Cradle/Bloodline': ['b.m4b'],
  })
  const { books } = await relPaths(root)
  assert.deepEqual(books, [
    path.join('Will Wight', 'Cradle', '01 - Unsouled'),
    path.join('Will Wight', 'Cradle', 'Bloodline'),
  ])
})

test('scan: numeric subfolders without audio are not a disc set', async () => {
  const root = makeLibrary({ 'Some Author/1': ['cover.jpg'] })
  const { books } = await relPaths(root)
  assert.deepEqual(books, [])
})

test('scan: folders with no audio are skipped with a reason, not scanned as books', async () => {
  const root = makeLibrary({ 'Art Only': ['cover.jpg'], 'Empty Folder': [] })
  const { books, skipped } = await relPaths(root)
  assert.deepEqual(books, [])
  assert.deepEqual(skipped, ['Art Only: no audio files', 'Empty Folder: no audio files'])
})

test('scan: audio directly in a folder makes it the book even with subfolders', async () => {
  const root = makeLibrary({
    'Author/Book': ['a.m4b'],
    'Author/Book/extras': ['notes.txt'],
  })
  const { books } = await relPaths(root)
  assert.deepEqual(books, [path.join('Author', 'Book')])
})

test('scan: folders past the depth limit are reported rather than dropped', async () => {
  const root = makeLibrary({ 'a/b/c/d/e/Buried': ['z.mp3'] })
  const { books, skipped } = await relPaths(root)
  assert.deepEqual(books, [])
  assert.equal(skipped.length, 1)
  assert.match(skipped[0], /nested deeper than 5 levels/)
})

test('scan: hidden folders are ignored', async () => {
  const root = makeLibrary({ '.hidden/Book': ['a.mp3'], 'Author/Real': ['b.mp3'] })
  const { books } = await relPaths(root)
  assert.deepEqual(books, [path.join('Author', 'Real')])
})
