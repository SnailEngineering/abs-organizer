const test = require('node:test')
const assert = require('node:assert/strict')

const { csvCell, csvTable } = require('../src/main/csv')

test('csv: a cell that would start a formula is marked as text', () => {
  for (const v of ['=HYPERLINK("x")', '+1', '-1+2', '@SUM(A1)', '\t=1', '\r=1']) {
    assert.ok(csvCell(v).replace(/^"/, '').startsWith("'"), `${JSON.stringify(v)} is neutralised`)
  }
})

test('csv: ordinary text is left as it is', () => {
  assert.equal(csvCell('Inception (2010)'), 'Inception (2010)')
  assert.equal(csvCell('95%'), '95%')
  assert.equal(csvCell(null), '')
  assert.equal(csvCell(2010), '2010')
})

test('csv: commas, quotes and newlines are quoted, after the formula mark', () => {
  assert.equal(csvCell('a, b'), '"a, b"')
  assert.equal(csvCell('say "hi"'), '"say ""hi"""')
  assert.equal(csvCell('=1,2'), `"'=1,2"`)
})

test('csv: a table ends with a newline and has no comment row', () => {
  assert.equal(csvTable([['a', 'b'], ['1', '2']]), 'a,b\n1,2\n')
})
