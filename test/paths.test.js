const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { sanitizeSegment, isInsideRoot } = require('../src/main/paths')

test('sanitizeSegment: passes a clean segment unchanged', () => {
  assert.equal(sanitizeSegment('Brandon Sanderson'), 'Brandon Sanderson')
})

test('sanitizeSegment: rewrites colons readably', () => {
  assert.equal(sanitizeSegment('Oathbringer: Book Three'), 'Oathbringer - Book Three')
})

test('sanitizeSegment: replaces path separators so subdirs cannot be injected', () => {
  assert.equal(sanitizeSegment('AC/DC'), 'AC-DC')
  assert.equal(sanitizeSegment('foo\\bar'), 'foo-bar')
})

test('sanitizeSegment: strips Windows-illegal characters', () => {
  assert.equal(sanitizeSegment('what?'), 'what')
  assert.equal(sanitizeSegment('a"b<c>d|e*f'), 'abcd-ef')
})

test('sanitizeSegment: collapses whitespace and trims', () => {
  assert.equal(sanitizeSegment('  too   spaced  '), 'too spaced')
})

test('sanitizeSegment: strips trailing dots and spaces (Windows)', () => {
  assert.equal(sanitizeSegment('Title.'), 'Title')
  assert.equal(sanitizeSegment('Title .'), 'Title')
})

test('sanitizeSegment: strips leading dots so we never create hidden dirs', () => {
  assert.equal(sanitizeSegment('.hidden'), 'hidden')
})

test('sanitizeSegment: prefixes Windows reserved names', () => {
  assert.equal(sanitizeSegment('CON'), '_CON')
  assert.equal(sanitizeSegment('NUL.txt'), '_NUL.txt')
})

test('sanitizeSegment: handles null/empty', () => {
  assert.equal(sanitizeSegment(null), '')
  assert.equal(sanitizeSegment(''), '')
})

test('isInsideRoot: child is inside', () => {
  assert.equal(isInsideRoot('/a/b/c', '/a'), true)
})

test('isInsideRoot: equal path is inside', () => {
  assert.equal(isInsideRoot('/a', '/a'), true)
})

test('isInsideRoot: sibling is not inside', () => {
  assert.equal(isInsideRoot('/a2/b', '/a'), false)
})

test('isInsideRoot: parent traversal is not inside', () => {
  assert.equal(isInsideRoot(path.resolve('/a/../b'), '/a'), false)
})
