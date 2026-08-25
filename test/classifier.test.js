const test = require('node:test')
const assert = require('node:assert/strict')
const { classify, classifyAll } = require('../src/main/classifier')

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

test('classify: depth=1 without ASIN is anomaly', () => {
  assert.equal(classify(folder({ folderName: 'Warbreaker' })), 'anomaly')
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
