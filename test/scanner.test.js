const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { scan } = require('../src/main/scanner')
const { detectItem, isDiscPartName } = require('../src/main/media/audiobooks/detect')
const { extractAsin } = require('../src/main/media/audiobooks/asin')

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
  // The walk is shared; what counts as a book is the audiobook type's answer.
  const { items: books, skipped } = await scan(root, { detectItem })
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

test('scan: sibling "Book 1" / "Book 2" folders are separate books, not discs', async () => {
  // The regression this guards: "book" was treated as a disc-part word, so a
  // shelf of separately-named books collapsed into one entry and the rest
  // disappeared from the library without a word.
  const root = makeLibrary({
    'Some Author/Book 1': ['a.m4b'],
    'Some Author/Book 2': ['b.m4b'],
    'Some Author/Book 3': ['c.m4b'],
  })
  const { books } = await relPaths(root)
  assert.deepEqual(books, [
    path.join('Some Author', 'Book 1'),
    path.join('Some Author', 'Book 2'),
    path.join('Some Author', 'Book 3'),
  ])
})

test('scan: a child carrying an ASIN means the parent is a shelf, not a disc set', async () => {
  const root = makeLibrary({
    'Shelf/Part 1 [B00XXXXXXX]': ['a.m4b'],
    'Shelf/Part 2 [B00YYYYYYY]': ['b.m4b'],
  })
  const { books } = await relPaths(root)
  assert.deepEqual(books, [
    path.join('Shelf', 'Part 1 [B00XXXXXXX]'),
    path.join('Shelf', 'Part 2 [B00YYYYYYY]'),
  ])
})

test('scan: numbered book folders are a series, not a disc set', async () => {
  const root = makeLibrary({
    'Author/Series/01 - First': ['a.m4b'],
    'Author/Series/02 - Second': ['b.m4b'],
  })
  const { books } = await relPaths(root)
  assert.equal(books.length, 2)
})

test('scan: unambiguous disc naming still collapses', async () => {
  const root = makeLibrary({
    'A Book/Part 1': ['a.mp3'],
    'A Book/Part 2': ['b.mp3'],
  })
  const { books, raw } = await relPaths(root)
  assert.deepEqual(books, ['A Book'])
  assert.equal(raw[0].multiDisc, true)
})

test('scan: startAt walks one folder and describes it relative to the root', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-startat-'))
  for (const rel of ['A/Book One', 'A/Series/1 - Two', 'B/Book Three']) {
    fs.mkdirSync(path.join(root, rel), { recursive: true })
    fs.writeFileSync(path.join(root, rel, '01.m4b'), 'audio')
  }
  const whole = await scan(root, { detectItem })
  const part = await scan(root, { detectItem, startAt: 'A' })
  assert.deepEqual(part.items, whole.items.filter(i => i.relativePath.startsWith('A' + path.sep)),
    'the same items, at the same depth, as walking from the top finds')
})

test('scan: isCancelled stops the walk between folders', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-scan-cancel-'))
  for (const name of ['A', 'B', 'C']) {
    fs.mkdirSync(path.join(root, name, 'Book'), { recursive: true })
    fs.writeFileSync(path.join(root, name, 'Book', '01.m4b'), '')
  }
  let asked = 0
  const { items } = await scan(root, {
    detectItem: ({ entries }) => (entries.some(e => e.isFile()) ? { kind: 'item', fields: {} } : null),
    isCancelled: () => ++asked > 2,
  })
  assert.ok(items.length < 3, 'a cancelled walk does not reach every folder')
})
