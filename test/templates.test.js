const test = require('node:test')
const assert = require('node:assert/strict')

const { render, validate, TemplateError, parse } = require('../src/main/templates')

// The layout engine is media-agnostic, so these fixtures are made up rather
// than borrowed from a real type. The audiobook pattern's own behaviour is
// asserted where it belongs, against buildProposal.

const TOKENS = [
  { id: 'author', label: 'Author', fallback: 'Unknown Author' },
  { id: 'series', label: 'Series' },
  { id: 'position', label: 'Position' },
  { id: 'title', label: 'Title', fallback: 'Unknown Title' },
  { id: 'asin', label: 'ID' },
]

const PATTERN = '{author}/{series?}/{position:02 - }{title}{ [asin]}'
const lay = (values, pattern = PATTERN) => render(pattern, values, { tokens: TOKENS })

// --- substitution --------------------------------------------------------

test('templates: a segment per folder, in the order the pattern writes them', () => {
  assert.deepEqual(
    lay({ author: 'Brandon Sanderson', series: 'The Stormlight Archive', position: '1', title: 'The Way of Kings', asin: 'B003P2WO5E' }),
    ['Brandon Sanderson', 'The Stormlight Archive', '01 - The Way of Kings [B003P2WO5E]']
  )
})

test('templates: literal text outside a group is kept verbatim', () => {
  assert.deepEqual(
    render('{title} ({position})', { title: 'Dune', position: '1965' }, { tokens: TOKENS }),
    ['Dune (1965)']
  )
})

// --- padding -------------------------------------------------------------

test('templates: whole numbers pad to the declared width', () => {
  assert.equal(lay({ author: 'A', title: 'T', position: '7' })[1], '07 - T')
  assert.equal(lay({ author: 'A', title: 'T', position: '12' })[1], '12 - T')
})

test('templates: a number already wider than the padding is left alone', () => {
  assert.equal(lay({ author: 'A', title: 'T', position: '123' })[1], '123 - T')
})

test('templates: a decimal position is written as it is, never zero-padded', () => {
  assert.equal(lay({ author: 'A', title: 'T', position: '2.5' })[1], '2.5 - T')
})

test('templates: padding a value that is not a number leaves it alone', () => {
  assert.equal(lay({ author: 'A', title: 'T', position: 'IV' })[1], 'IV - T')
})

// --- optional groups -----------------------------------------------------

test('templates: an empty optional token drops its whole segment', () => {
  assert.deepEqual(lay({ author: 'Brandon Sanderson', series: null, title: 'Warbreaker', asin: 'B0' }),
    ['Brandon Sanderson', 'Warbreaker [B0]'])
})

test('templates: an optional token that has a value keeps its segment', () => {
  assert.equal(lay({ author: 'A', series: 'S', title: 'T' }).length, 3)
})

test('templates: a whitespace-only value counts as empty', () => {
  assert.deepEqual(lay({ author: 'A', series: '   ', title: 'T' }), ['A', 'T'])
})

// --- literal text inside a group -----------------------------------------

test('templates: literal text inside a group vanishes with its token', () => {
  assert.equal(lay({ author: 'A', title: 'T', asin: null })[1], 'T')
  assert.equal(lay({ author: 'A', title: 'T', asin: 'B0XX' })[1], 'T [B0XX]')
})

test('templates: a trailing literal goes with its token too', () => {
  assert.equal(lay({ author: 'A', title: 'T', position: null })[1], 'T')
  assert.equal(lay({ author: 'A', title: 'T', position: '3' })[1], '03 - T')
})

test('templates: a token can be named explicitly when the literal has letters', () => {
  assert.deepEqual(
    render('{title}{ - Disc {position}}', { title: 'T', position: '2' }, { tokens: TOKENS }),
    ['T - Disc 2']
  )
  assert.deepEqual(
    render('{title}{ - Disc {position}}', { title: 'T' }, { tokens: TOKENS }),
    ['T']
  )
})

// --- fallbacks -----------------------------------------------------------

test('templates: a token with a declared fallback never renders empty', () => {
  assert.deepEqual(lay({ author: null, title: null, asin: 'B0' }),
    ['Unknown Author', 'Unknown Title [B0]'])
})

test('templates: a required folder the item cannot fill is refused, not dropped', () => {
  // Dropped, `{author}/{title}` with no title would propose the item *as* its
  // author's folder.
  assert.throws(
    () => render('{author}/{title}', { author: 'A' }, { tokens: [{ id: 'author' }, { id: 'title' }] }),
    TemplateError
  )
  assert.throws(
    () => render('{author}/{asin}', { author: 'A' }, { tokens: [{ id: 'author' }, { id: 'asin' }] }),
    /without a name/
  )
})

test('templates: an empty token beside text that survives keeps its segment', () => {
  assert.deepEqual(
    render('{author}/{title}{ [asin]}', { author: 'A', title: 'T' }, { tokens: [{ id: 'author' }, { id: 'title' }, { id: 'asin' }] }),
    ['A', 'T']
  )
})

// --- sanitizing ----------------------------------------------------------

test('templates: a separator in a value cannot become a directory boundary', () => {
  assert.deepEqual(lay({ author: 'AC/DC Author', title: 'T' }), ['AC-DC Author', 'T'])
})

test('templates: a separator arriving inside a group is caught too', () => {
  const out = lay({ author: 'A', title: 'T', asin: 'B01/../../etc' })
  assert.equal(out.length, 2)
  assert.ok(!out[1].includes('/'), out[1])
})

test('templates: a value is sanitized in its own right, not only once assembled', () => {
  // Trailing dots break on Windows. "So, Anyway..." has to lose them as a
  // title, not keep them because an ASIN suffix happened to follow.
  assert.equal(lay({ author: 'A', title: 'So, Anyway...', asin: 'B0' })[1], 'So, Anyway [B0]')
})

test('templates: a value that sanitizes away is refused, never a segment', () => {
  // ".." is the one that matters: a segment of it would climb out of the root.
  assert.throws(
    () => render('{author}/{title}', { author: '..', title: 'T' }, { tokens: [{ id: 'author' }, { id: 'title' }] }),
    TemplateError
  )
})

test('templates: a last folder that could be dropped is not a layout', () => {
  const tokens = [{ id: 'author' }, { id: 'title' }, { id: 'asin' }]
  assert.match(validate('{author}/{title}{ [asin?]}', tokens).error, /cannot be optional/)
  assert.equal(validate('{author}/{series?}/{title}', [...tokens, { id: 'series' }]).ok, true, 'optional above it is fine')
})

// --- parsing -------------------------------------------------------------

test('templates: empty segments in a pattern are not empty folders', () => {
  assert.deepEqual(render('{author}//{title}/', { author: 'A', title: 'T' }, { tokens: TOKENS }), ['A', 'T'])
})

test('templates: an unclosed brace is refused rather than rendered', () => {
  assert.throws(() => parse('{author'), TemplateError)
})

// --- validation ----------------------------------------------------------

test('templates: a pattern using the type\'s tokens validates', () => {
  assert.deepEqual(validate(PATTERN, TOKENS), { ok: true, error: null })
})

test('templates: a token the type does not have is named in the error', () => {
  const { ok, error } = validate('{author}/{narrator}/{title}', TOKENS)
  assert.equal(ok, false)
  assert.match(error, /\{narrator\}/)
})

test('templates: an empty pattern is refused', () => {
  assert.equal(validate('', TOKENS).ok, false)
  assert.equal(validate('   ', TOKENS).ok, false)
})

test('templates: a pattern with no tokens at all is refused', () => {
  const { ok, error } = validate('Books/Everything', TOKENS)
  assert.equal(ok, false)
  assert.match(error, /every item the same folder name/)
})

test('templates: the last folder must name the item', () => {
  const { ok, error } = validate('{author}/{title}/Audio', TOKENS)
  assert.equal(ok, false)
  assert.match(error, /last folder/)
})

test('templates: an unclosed brace fails validation with a reason, not a throw', () => {
  const { ok, error } = validate('{author}/{title', TOKENS)
  assert.equal(ok, false)
  assert.match(error, /never closed/)
})
