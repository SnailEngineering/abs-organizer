const test = require('node:test')
const assert = require('node:assert/strict')

const { cleanAuthorName, cleanAuthorNames } = require('../src/main/media/audiobooks/names')

test('cleanAuthorName: leaves an ordinary name alone', () => {
  assert.equal(cleanAuthorName('Brandon Sanderson'), 'Brandon Sanderson')
  assert.equal(cleanAuthorName('J. R. R. Tolkien'), 'J. R. R. Tolkien')
  assert.equal(cleanAuthorName('Neil deGrasse Tyson'), 'Neil deGrasse Tyson')
})

test('cleanAuthorName: drops a parenthetical the catalog truncated', () => {
  // A genuine Audnexus response. Left alone it becomes a folder name.
  assert.equal(
    cleanAuthorName('Diane Wood Middlebrook (Professor of English'),
    'Diane Wood Middlebrook'
  )
})

test('cleanAuthorName: drops role annotations', () => {
  assert.equal(cleanAuthorName('Stephen Mitchell - translator'), 'Stephen Mitchell')
  assert.equal(cleanAuthorName('Homer (translator)'), 'Homer')
  assert.equal(cleanAuthorName('Christopher Tolkien (editor)'), 'Christopher Tolkien')
  assert.equal(cleanAuthorName('Neil deGrasse Tyson (Foreword)'), 'Neil deGrasse Tyson')
  assert.equal(cleanAuthorName('Some Author - translator, editor'), 'Some Author')
})

test('cleanAuthorName: drops post-nominal titles', () => {
  assert.equal(cleanAuthorName('Jordan B. Peterson, PhD'), 'Jordan B. Peterson')
  assert.equal(cleanAuthorName('Mary Roach, M.A.'), 'Mary Roach')
})

test('cleanAuthorName: converts an inverted name to First Last', () => {
  assert.equal(cleanAuthorName('Sanderson, Brandon'), 'Brandon Sanderson')
  assert.equal(cleanAuthorName('Martin, George R. R.'), 'George R. R. Martin')
})

test('cleanAuthorName: leaves a generational suffix in place', () => {
  assert.equal(cleanAuthorName('Smith, Jr.'), 'Smith, Jr.')
})

test('cleanAuthorName: never erases the name entirely', () => {
  assert.equal(cleanAuthorName('(translator)'), '(translator)')
  assert.equal(cleanAuthorName(''), '')
  assert.equal(cleanAuthorName(null), '')
})

test('cleanAuthorNames: drops blanks and collapses duplicates', () => {
  assert.deepEqual(
    cleanAuthorNames(['Brandon Sanderson', 'Sanderson, Brandon', '', 'Homer (translator)']),
    ['Brandon Sanderson', 'Homer']
  )
})
