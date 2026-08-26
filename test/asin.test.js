const test = require('node:test')
const assert = require('node:assert/strict')

const { extractAsin, isAsin, sameAsin } = require('../src/main/media/audiobooks/asin')

test('extractAsin: reads the familiar B-prefixed form', () => {
  assert.equal(extractAsin('Warbreaker [B003EZYDBO]'), 'B003EZYDBO')
})

test('extractAsin: reads the numeric form publishers with an ISBN use', () => {
  // The regression this guards: Libation writes whichever ID the title
  // carries, and a B-only pattern discarded these — reporting "Missing
  // Audible ID" and proposing a rename on a correctly-named folder.
  assert.equal(extractAsin('Billion Dollar Whale [1478948000]'), '1478948000')
  assert.equal(extractAsin('Sandworm [0593146786]'), '0593146786')
  assert.equal(extractAsin('Something [123456789X]'), '123456789X')
})

test('extractAsin: normalises to upper case', () => {
  assert.equal(extractAsin('Warbreaker [b003ezydbo]'), 'B003EZYDBO')
})

test('extractAsin: does not mistake bracket-prefix numbering for an ID', () => {
  assert.equal(extractAsin('[01] The Original Adventures of Hank the Cowdog'), null)
  assert.equal(extractAsin('[A1] The Homeless Pooch'), null)
  assert.equal(extractAsin('Some Book [2020]'), null)
  assert.equal(extractAsin('Plain Title'), null)
})

test('isAsin: accepts both shapes and rejects near-misses', () => {
  assert.ok(isAsin('B003EZYDBO'))
  assert.ok(isAsin('1478948000'))
  assert.ok(isAsin('123456789X'))
  assert.ok(!isAsin('B003EZYDB'))    // nine characters
  assert.ok(!isAsin('147894800'))    // nine digits
  assert.ok(!isAsin('01'))
  assert.ok(!isAsin(''))
})

test('sameAsin: compares case-insensitively so casing is not a rename', () => {
  assert.ok(sameAsin('B003EZYDBO', 'b003ezydbo'))
  assert.ok(sameAsin(null, null))
  assert.ok(!sameAsin('B003EZYDBO', null))
  assert.ok(!sameAsin('B003EZYDBO', '1478948000'))
})
