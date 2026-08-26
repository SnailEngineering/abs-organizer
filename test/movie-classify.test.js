const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { classifyAll, classify, nameKey } = require('../src/main/media/movies/classifier')
const { computeIssues } = require('../src/main/media/movies/issues')
const { FILTERS } = require('../src/main/media/movies/filters')
const { open } = require('../src/main/db')
const librariesRepo = require('../src/main/db/repo/libraries')
const scansRepo = require('../src/main/db/repo/scans')
const itemsRepo = require('../src/main/db/repo/items')

const item = (relPath, over = {}) => ({
  relativePath: relPath,
  segments: relPath.split('/'),
  folderName: relPath.split('/').pop(),
  ...over,
})

const classifyOne = relPath => classifyAll([item(relPath)])[0]

// --- classification -------------------------------------------------------

test('movie classify: a folder in the target shape is clean', () => {
  const c = classifyOne('Inception (2010)')
  assert.equal(c.classification, 'clean')
  assert.equal(c.shelved, false)
})

test('movie classify: no year is the thing most worth saying about a name', () => {
  assert.equal(classifyOne('Inception').classification, 'missing_year')
})

test('movie classify: an edition inside the title is not the same as one written properly', () => {
  assert.equal(classifyOne('Blade Runner Final Cut (1982)').classification, 'edition_in_title')
  assert.equal(
    classifyOne("Blade Runner (1982) {edition-Final Cut}").classification, 'clean',
    'written the way Plex reads it, there is nothing to fix'
  )
})

test('movie classify: a name with nothing but release junk cannot be read', () => {
  assert.equal(classifyOne('1080p.BluRay.x264').classification, 'anomaly')
})

test('movie classify: where a film sits is reported beside its name, not instead of it', () => {
  // A badly-named film on a shelf has both problems and neither should hide
  // the other.
  const c = classifyAll([item('Action/Inception')])[0]
  assert.equal(c.classification, 'missing_year')
  assert.equal(c.shelved, true)
})

test('movie classify: a film directly under the root is not shelved', () => {
  assert.equal(classifyAll([item('Inception (2010)')])[0].shelved, false)
})

// --- duplicates -----------------------------------------------------------

test('movie classify: the same title and year twice is a duplicate', () => {
  const all = classifyAll([item('Inception (2010)'), item('Action/Inception (2010)')])
  assert.deepEqual(all.map(i => i.classification), ['duplicate', 'duplicate'])
})

test('movie classify: a remake is not a duplicate of its original', () => {
  const all = classifyAll([item('The Mummy (1999)'), item('The Mummy (2017)')])
  assert.deepEqual(all.map(i => i.classification), ['clean', 'clean'])
})

test('movie classify: two copies carrying one id are a duplicate whatever they are named', () => {
  const all = classifyAll([
    item('Inception (2010) {imdb-tt1375666}'),
    item('Inception.2010.1080p.BluRay {imdb-tt1375666}'),
  ])
  assert.deepEqual(all.map(i => i.classification), ['duplicate', 'duplicate'])
})

test('movie classify: a name with too little to identify it groups with nothing', () => {
  assert.equal(nameKey({ title: 'Inception', year: null }), null, 'a title alone is not an identity')
  const all = classifyAll([item('Inception'), item('Interstellar')])
  assert.ok(all.every(i => i.classification !== 'duplicate'))
})

// --- issues ---------------------------------------------------------------

const meta = (over = {}) => ({ tmdbId: '27205', imdbId: 'tt1375666', title: 'Inception', year: '2010', ...over })
const codes = (...args) => computeIssues(...args).map(i => i.code)

test('movie issues: a classification becomes the issue that explains it', () => {
  assert.deepEqual(codes(classifyOne('Inception'), null), ['missing_year'])
  assert.deepEqual(codes(classifyOne('1080p.BluRay.x264'), null), ['anomaly'])
})

test('movie issues: being on a shelf is its own issue', () => {
  const shelved = classifyAll([item('Action/Inception (2010)')])[0]
  assert.deepEqual(codes(shelved, null), ['shelved'])
})

test('movie issues: a year that disagrees is worse than one that is missing', () => {
  // A server matches the wrong film confidently rather than not at all.
  const wrong = codes(classifyOne('Inception (2012)'), meta())
  assert.ok(wrong.includes('wrong_year'))
  const issue = computeIssues(classifyOne('Inception (2012)'), meta()).find(i => i.code === 'wrong_year')
  assert.match(issue.label, /2010/, 'and it says what the right one is')
})

test('movie issues: a title differing from the provider is noted, not condemned', () => {
  const found = computeIssues(classifyOne('Inception 2 (2010)'), meta()).find(i => i.code === 'wrong_title')
  assert.equal(found.severity, 'info')
})

test('movie issues: a title that only differs in punctuation is not a difference', () => {
  assert.ok(!codes(classifyOne('Inception (2010)'), meta()).includes('wrong_title'))
  assert.ok(!codes(classifyOne('inception (2010)'), meta({ title: 'Inception' })).includes('wrong_title'))
})

test('movie issues: an id is only missing when the layout asks for one', () => {
  const diffWithoutId = { year: false, id: false, current: {}, proposed: {} }
  assert.ok(!codes(classifyOne('Inception (2010)'), meta(), diffWithoutId).includes('missing_id'))

  const diffWantingId = { year: false, id: true, current: { imdbId: null, tmdbId: null }, proposed: { imdbId: 'tt1375666' } }
  assert.ok(codes(classifyOne('Inception (2010)'), meta(), diffWantingId).includes('missing_id'))
})

test('movie issues: a folder named for the file is the most obvious thing wrong', () => {
  // "Inception.2010.1080p.BluRay.x264-SPARKS" parses to the right title and
  // year, so every other check passes it. Without this the messiest folder in
  // a downloaded library never appears under "needs attention".
  const diff = { year: false, id: false, name: true, current: {}, proposed: {} }
  const found = computeIssues(classifyOne('Inception.2010.1080p.BluRay.x264-SPARKS'), meta(), diff)
  assert.ok(found.some(i => i.code === 'release_noise'))
})

test('movie issues: a rename already explained is not explained twice', () => {
  // "Blade Runner Final Cut (1982)" becoming "Blade Runner (1982) {edition-Final
  // Cut}" is a rename, and `edition_in_title` has already said why.
  const diff = { year: false, id: false, name: true, current: {}, proposed: {} }
  const found = codes(classifyOne('Blade Runner Final Cut (1982)'), meta({ title: 'Blade Runner', year: '1982' }), diff)
  assert.ok(found.includes('edition_in_title'))
  assert.ok(!found.includes('release_noise'))
})

test('movie issues: a folder already in the target shape has nothing said about it', () => {
  const diff = { year: false, id: false, name: false, current: {}, proposed: {} }
  assert.deepEqual(codes(classifyOne('Inception (2010)'), meta(), diff), [])
})

test('movie issues: the same problem is never reported twice', () => {
  const diff = { year: true, id: false, current: { year: null }, proposed: { year: '2010' }, }
  const found = codes(classifyOne('Inception'), meta(), diff)
  assert.deepEqual(found.filter(c => c === 'missing_year').length, 1)
})

// --- the filters are real SQL --------------------------------------------

test('movie filters: every fragment runs, for both a count and a list', () => {
  // A fragment that does not parse fails the moment a tab is clicked, and
  // nothing else in the app would catch it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-mf-'))
  const db = open(path.join(dir, 'test.db'))
  const libraryId = librariesRepo.create(db, { mediaType: 'movies', name: 'Films', rootPath: dir })
  const scanId = scansRepo.start(db, libraryId, { status: 'done' })
  itemsRepo.insertMany(db, {
    libraryId,
    scanId,
    items: [{ relPath: 'Inception (2010)', name: 'Inception (2010)', depth: 0, kind: 'folder', classification: 'clean', pending: false }],
  })

  const counts = itemsRepo.counts(db, scanId, FILTERS)
  for (const filter of FILTERS) {
    assert.equal(typeof counts[filter.id], 'number', `${filter.id} counts`)
    assert.ok(Array.isArray(itemsRepo.page(db, scanId, { filter: filter.id, filters: FILTERS }).items), `${filter.id} lists`)
  }
  db.close()
})

test('movie filters: each tab can label and explain itself, and keeps its SQL', () => {
  for (const filter of FILTERS) {
    assert.equal(typeof filter.label, 'string', `${filter.id} has a label`)
    assert.equal(typeof filter.help, 'string', `${filter.id} explains itself`)
  }
  assert.ok(FILTERS.some(f => f.id === 'all'), 'there is always an everything tab')
})
