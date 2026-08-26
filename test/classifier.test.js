const test = require('node:test')
const assert = require('node:assert/strict')
const { classify, classifyAll } = require('../src/main/media/audiobooks/classifier')

function folder(over = {}) {
  return {
    path: '/lib/Author/Book',
    relativePath: 'Author/Book',
    segments: ['Author', 'Book'],
    folderName: 'Book',
    asin: null,
    ...over,
  }
}

test('classify: depth=1 with ASIN is clean', () => {
  assert.equal(classify(folder({ folderName: 'Warbreaker [B003EZYDBO]' })), 'clean')
})

test('classify: a normally-named book in an author folder is clean without an ASIN', () => {
  // This used to return 'anomaly' and put "Unrecognized format" on the great
  // majority of any normal library — 225 of 231 anomalies on a real 1,100
  // book library were this case. A missing Audible ID is its own issue; it
  // does not make the folder unreadable.
  assert.equal(classify(folder({ folderName: 'Warbreaker' })), 'clean')
})

test('classify: depth=2 with series number is clean', () => {
  assert.equal(classify(folder({
    segments: ['Author', 'Series', '01 - Book'],
    folderName: '01 - Book',
  })), 'clean')
})

test('classify: depth=2 without series number needs_number', () => {
  assert.equal(classify(folder({
    segments: ['Author', 'Series', 'Book'],
    folderName: 'Book',
  })), 'needs_number')
})

test('classify: _ep# suffix is ep_export', () => {
  assert.equal(classify(folder({
    segments: ['StarTrekStuff_ep6'],
    folderName: 'StarTrekStuff_ep6',
  })), 'ep_export')
})

test('classify: parent named Books triggers flat_books', () => {
  assert.equal(classify(folder({
    segments: ['Books', 'Galaxy in Flames [B076B516QM]'],
    folderName: 'Galaxy in Flames [B076B516QM]',
  })), 'flat_books')
})

test('classify: all-lowercase runtogether is anomaly', () => {
  assert.equal(classify(folder({ folderName: 'theemporersblades' })), 'anomaly')
})

test('classify: CamelCase no spaces is anomaly', () => {
  assert.equal(classify(folder({ folderName: 'FreetheDarknessKingsDarkTidingsBook1' })), 'anomaly')
})

test('classifyAll: dupe ASINs flagged as duplicate', () => {
  const a = folder({ path: '/lib/a', folderName: 'A [B0XX]', asin: 'B0XX' })
  const b = folder({ path: '/lib/b', folderName: 'B [B0XX]', asin: 'B0XX' })
  const out = classifyAll([a, b])
  assert.equal(out[0].classification, 'duplicate')
  assert.equal(out[1].classification, 'duplicate')
})

test('classifyAll: unique ASINs untouched', () => {
  const a = folder({ path: '/lib/a', folderName: 'A [B0AA]', asin: 'B0AA' })
  const b = folder({ path: '/lib/b', folderName: 'B [B0BB]', asin: 'B0BB' })
  const out = classifyAll([a, b])
  assert.notEqual(out[0].classification, 'duplicate')
  assert.notEqual(out[1].classification, 'duplicate')
})

test('classify: a numeric Audible ID counts as an identified book', () => {
  const folder = {
    folderName: 'Billion Dollar Whale [1478948000]',
    segments: ['Bradley Hope', 'Billion Dollar Whale [1478948000]'],
  }
  assert.equal(classify(folder), 'clean')
})

test('classify: only a name with no word boundaries is unreadable', () => {
  const at = (folderName, segments) => classify({ folderName, segments: segments ?? ['Author', folderName] })
  assert.equal(at('theemporersblades'), 'anomaly')
  assert.equal(at('FreetheDarknessKingsDarkTidingsBook1'), 'anomaly')
  // Lower-cased but properly spaced is a title difference, not a broken name.
  assert.equal(at('american gods'), 'clean')
  assert.equal(at('Brave New World'), 'clean')
})

test('classify: an _ep export keeps its label when a copy suffix is appended', () => {
  const at = folderName => classify({ folderName, segments: [folderName] })
  assert.equal(at('TheCostofDiscipleship_ep6'), 'ep_export')
  assert.equal(at('TheCostofDiscipleship_ep6 (1)'), 'ep_export')
})

test('classify: a book outside any author folder is flagged as such', () => {
  assert.equal(classify({ folderName: 'Hereticus', segments: ['Hereticus'] }), 'flat_books')
  assert.equal(classify({ folderName: 'Book', segments: ['Unsorted', 'Book'] }), 'flat_books')
  assert.equal(classify({ folderName: 'Book', segments: ['Books', 'Book'] }), 'flat_books')
})

test('classifyAll: reports the location problem alongside the name problem', () => {
  const [ep] = classifyAll([{ folderName: 'Thing_ep6', segments: ['Thing_ep6'], asin: null }])
  assert.equal(ep.classification, 'ep_export')
  assert.equal(ep.notInAuthorFolder, true, 'an export at the root is also misfiled')

  const [filed] = classifyAll([{ folderName: 'Warbreaker', segments: ['Brandon Sanderson', 'Warbreaker'], asin: null }])
  assert.equal(filed.classification, 'clean')
  assert.equal(filed.notInAuthorFolder, false)
})

test('classify: nesting below author/series/book is its own category', () => {
  assert.equal(classify({ folderName: 'D', segments: ['A', 'B', 'C', 'D'] }), 'deep_nesting')
})
