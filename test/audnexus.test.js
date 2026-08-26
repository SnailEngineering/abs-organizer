const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

// audnexus.js calls electron-app-internal modules indirectly through paths.js;
// but cleanTitle/buildProposal are pure. We require the module after a guard:
const { buildProposal, shortTitle, acceptableTitles } = require('../src/main/media/audiobooks/audnexus')

const ROOT = path.sep === '/' ? '/lib' : 'C:\\lib'
const join = (...p) => p.join(path.sep)

function folder(over = {}) {
  return {
    path: join(ROOT, 'somewhere'),
    relativePath: 'somewhere',
    segments: ['somewhere'],
    folderName: 'somewhere',
    asin: null,
    ...over,
  }
}

test('buildProposal: series book with integer position pads to 2 digits', () => {
  const r = buildProposal(folder(), {
    asin: 'B003P2WO5E',
    title: 'The Way of Kings',
    authors: ['Brandon Sanderson'],
    seriesName: 'The Stormlight Archive',
    seriesPosition: 1,
  }, ROOT)
  assert.equal(r.proposedPath, join(ROOT, 'Brandon Sanderson', 'The Stormlight Archive', '01 - The Way of Kings [B003P2WO5E]'))
})

test('buildProposal: decimal position preserved', () => {
  const r = buildProposal(folder(), {
    asin: 'B0XX',
    title: 'Edgedancer',
    authors: ['Brandon Sanderson'],
    seriesName: 'The Stormlight Archive',
    seriesPosition: '2.5',
  }, ROOT)
  assert.equal(path.basename(r.proposedPath), '2.5 - Edgedancer [B0XX]')
})

test('buildProposal: standalone has no series folder, ASIN suffix', () => {
  const r = buildProposal(folder(), {
    asin: 'B003EZYDBO',
    title: 'Warbreaker',
    authors: ['Brandon Sanderson'],
    seriesName: null,
    seriesPosition: null,
  }, ROOT)
  assert.equal(r.proposedPath, join(ROOT, 'Brandon Sanderson', 'Warbreaker [B003EZYDBO]'))
})

test('buildProposal: a subtitle after a colon is dropped from the folder name', () => {
  const r = buildProposal(folder(), {
    asin: 'B0AA',
    title: 'Oathbringer: Book Three',
    authors: ['Brandon Sanderson'],
    seriesName: 'The Stormlight Archive',
    seriesPosition: 3,
  }, ROOT)
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 3)
  assert.equal(path.basename(r.proposedPath), '03 - Oathbringer [B0AA]')
})

test('buildProposal: a colon in a kept title never becomes a path separator', () => {
  // keepTitle bypasses subtitle shortening, so this is the path where a colon
  // can still reach the filesystem.
  const r = buildProposal(folder(), {
    asin: 'B0AA',
    title: 'The Lion: Son of the Forest',
    authors: ['Mike Brooks'],
    seriesName: null,
    seriesPosition: null,
  }, ROOT, { keepTitle: 'The Lion: Son of the Forest' })
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 2)
  assert.equal(path.basename(r.proposedPath), 'The Lion - Son of the Forest [B0AA]')
})

test('shortTitle: prefers the separate subtitle field when there is one', () => {
  assert.equal(shortTitle({ title: 'Billion Dollar Whale', subtitle: 'The Man Who Fooled Wall Street' }), 'Billion Dollar Whale')
  assert.equal(shortTitle({ title: 'Oathbringer: Book Three of the Stormlight Archive', subtitle: 'Book Three of the Stormlight Archive' }), 'Oathbringer')
})

test('shortTitle: leaves a title alone when there is nothing to strip', () => {
  assert.equal(shortTitle({ title: 'Project Hail Mary' }), 'Project Hail Mary')
  assert.equal(shortTitle({ title: 'So, Anyway...' }), 'So, Anyway...')
})

test('acceptableTitles: both the short and the full form are legitimate', () => {
  const m = { title: 'FREE: The Future of a Radical Price' }
  assert.deepEqual(acceptableTitles(m), ['FREE', 'FREE: The Future of a Radical Price'])
})

test('buildProposal: author with slash does not create an unintended folder', () => {
  const r = buildProposal(folder(), {
    asin: 'B0BB',
    title: 'Some Album Book',
    authors: ['AC/DC Author'],
    seriesName: null,
    seriesPosition: null,
  }, ROOT)
  // Standalone: relative path under root must be exactly author/book
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 2)
  assert.ok(r.proposedPath.includes('AC-DC Author'))
})

test('buildProposal: confidence boosted by ASIN match', () => {
  const matched = buildProposal(folder({ asin: 'B0CC' }), {
    asin: 'B0CC', title: 'X', authors: ['Y'], seriesName: null, seriesPosition: null,
  }, ROOT)
  const unmatched = buildProposal(folder(), {
    asin: 'B0CC', title: 'X', authors: ['Y'], seriesName: null, seriesPosition: null,
  }, ROOT)
  assert.ok(matched.confidence > unmatched.confidence)
})

test('buildProposal: changed=false when proposed path equals current path', () => {
  const here = join(ROOT, 'Brandon Sanderson', 'Warbreaker [B003EZYDBO]')
  const r = buildProposal(folder({ path: here }), {
    asin: 'B003EZYDBO',
    title: 'Warbreaker',
    authors: ['Brandon Sanderson'],
    seriesName: null,
    seriesPosition: null,
  }, ROOT)
  assert.equal(r.changed, false)
})

test('buildProposal: a non-numeric series position does not become a folder named NaN', () => {
  const r = buildProposal(folder(), {
    asin: 'B0DD', title: 'Foo', authors: ['A B'], seriesName: 'S', seriesPosition: 'abc',
  }, ROOT)
  assert.ok(!r.proposedPath.includes('NaN'), r.proposedPath)
  assert.equal(path.basename(r.proposedPath), 'Foo [B0DD]')
})

test('buildProposal: separators in the ASIN cannot create extra folders', () => {
  const r = buildProposal(folder(), {
    asin: 'B01/../../etc', title: 'Foo', authors: ['A B'], seriesName: null, seriesPosition: null,
  }, ROOT)
  // Standalone: author/book and nothing deeper, whatever the ASIN contained.
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 2)
})

test('buildProposal: separators in the series position cannot create extra folders', () => {
  const r = buildProposal(folder(), {
    asin: 'B0EE', title: 'Foo', authors: ['A B'], seriesName: 'S', seriesPosition: '1/x',
  }, ROOT)
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 3)
})
