const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const { diffLocation: diffFor, describeDiff: describeFor, diffVocabulary, sameNumber, storedDiff } = require('../src/main/structure')
const { parseBookFolder, hasSeriesNumber } = require('../src/main/media/audiobooks/folder-name')
const audiobooks = require('../src/main/media/audiobooks')

// The diff is role-driven now: what a path segment means, and how the last
// one's name is read, come from the media type. These fixtures are audiobooks,
// so that is the type handed in — the assertions are unchanged.
const diffLocation = (a, b) => diffFor(a, b, audiobooks)
const describeDiff = diff => describeFor(diff, audiobooks)

const rel = (...p) => p.join(path.sep)

test('parseBookFolder: splits number, title and ASIN', () => {
  assert.deepEqual(parseBookFolder('01 - The Way of Kings [B003P2WO5E]'), {
    number: '01', title: 'The Way of Kings', asin: 'B003P2WO5E', bracketPrefixed: false,
  })
})

test('parseBookFolder: standalone with ASIN', () => {
  assert.deepEqual(parseBookFolder('Warbreaker [B003EZYDBO]'), {
    number: null, title: 'Warbreaker', asin: 'B003EZYDBO', bracketPrefixed: false,
  })
})

test('parseBookFolder: bare title', () => {
  assert.deepEqual(parseBookFolder('Bloodline'), {
    number: null, title: 'Bloodline', asin: null, bracketPrefixed: false,
  })
})

test('parseBookFolder: decimal position', () => {
  assert.equal(parseBookFolder('2.5 - Edgedancer').number, '2.5')
})

test('sameNumber: compares by value so padding is not a difference', () => {
  assert.ok(sameNumber('1', '01'))
  assert.ok(sameNumber('2.5', '2.50'))
  assert.ok(!sameNumber('1', '2'))
  assert.ok(!sameNumber(null, '1'))
  assert.ok(sameNumber(null, null))
})

test('diffLocation: identical paths report no change', () => {
  const p = rel('Andy Weir', 'Project Hail Mary [B08G9PRS1K]')
  const d = diffLocation(p, p)
  assert.equal(d.changed, false)
  assert.equal(d.structural, false)
  assert.equal(d.cosmetic, false)
})

test('diffLocation: a subtitle the folder omits is cosmetic, not a fix', () => {
  // The regression this guards: metadata is fetched for every book, and
  // official titles routinely carry a subtitle. Treating that as a fix
  // proposes a rename on an already correctly-filed library.
  const d = diffLocation(
    rel('Brandon Sanderson', 'The Stormlight Archive', '01 - The Way of Kings [B003P2WO5E]'),
    rel('Brandon Sanderson', 'The Stormlight Archive', '01 - The Way of Kings- Book One [B003P2WO5E]')
  )
  assert.equal(d.structural, false)
  assert.equal(d.cosmetic, true)
  assert.equal(d.title, true)
})

test('diffLocation: number padding alone is cosmetic', () => {
  const d = diffLocation(
    rel('Rachel Aaron', 'Heartstrikers', '1 - Nice Dragons Finish Last'),
    rel('Rachel Aaron', 'Heartstrikers', '01 - Nice Dragons Finish Last')
  )
  assert.equal(d.structural, false)
  assert.equal(d.cosmetic, true)
  assert.equal(d.number, false)
  assert.equal(d.padding, true)
})

test('diffLocation: a flat Books entry is structural', () => {
  const d = diffLocation(
    rel('Books', 'Galaxy in Flames [B076B516QM]'),
    rel('Dan Abnett', 'The Horus Heresy', '13 - Galaxy in Flames [B076B516QM]')
  )
  assert.equal(d.structural, true)
  assert.deepEqual(describeDiff(d), ['author folder', 'series folder', 'series number'])
})

test('diffLocation: a missing series number is structural', () => {
  const d = diffLocation(
    rel('Will Wight', 'Cradle', 'Bloodline'),
    rel('Will Wight', 'Cradle', '09 - Bloodline [B07MBLPBQZ]')
  )
  assert.equal(d.structural, true)
  assert.equal(d.number, true)
  assert.equal(d.asin, true)
})

test('diffLocation: a book that belongs one level deeper is structural', () => {
  const d = diffLocation(
    rel("Brent Weeks", "Shadow's Edge [B002V8DLIM]"),
    rel('Brent Weeks', 'Night Angel', "02 - Shadow's Edge [B002V8DLIM]")
  )
  assert.equal(d.structural, true)
  assert.equal(d.series, true)
  assert.equal(d.current.series, null)
  assert.equal(d.proposed.series, 'Night Angel')
})

test('parseBookFolder: reads a bracketed series position', () => {
  // A real convention in the wild: "[01] The Original Adventures of Hank the
  // Cowdog". Previously the whole prefix stayed in the title and the book
  // read as having no position at all.
  assert.deepEqual(parseBookFolder('[01] The Original Adventures of Hank the Cowdog'), {
    number: '01',
    title: 'The Original Adventures of Hank the Cowdog',
    asin: null,
    bracketPrefixed: true,
  })
})

test('parseBookFolder: leaves a letter-prefixed bracket alone', () => {
  const parsed = parseBookFolder('[A1] The Homeless Pooch')
  assert.equal(parsed.number, null)
  assert.equal(parsed.title, '[A1] The Homeless Pooch')
})

test('hasSeriesNumber: accepts both the target style and the bracketed one', () => {
  assert.ok(hasSeriesNumber('01 - Unsouled'))
  assert.ok(hasSeriesNumber('[01] Hank the Cowdog'))
  assert.ok(!hasSeriesNumber('Bloodline'))
  assert.ok(!hasSeriesNumber('[A1] The Homeless Pooch'))
})

test('diffLocation: restyling a bracketed number is a style change, not a retitle', () => {
  const d = diffLocation(
    rel('John R. Erickson', 'Hank the Cowdog', '[01] The Original Adventures'),
    rel('John R. Erickson', 'Hank the Cowdog', '01 - The Original Adventures')
  )
  assert.equal(d.number, false, 'the position itself is unchanged')
  assert.equal(d.title, false, 'the title is unchanged once the prefix is read')
  assert.equal(d.padding, true, 'but the numbering style differs')
  assert.equal(d.structural, false)
})

// --- a move no role explains ---------------------------------------------

test('diffLocation: an author change is reported once, as an author', () => {
  // `location` exists for moves the type's roles cannot describe. An audiobook
  // has roles for every level, so it should never be the one reporting them.
  const d = diffLocation(
    rel('Brent Weeks', 'Shadow\'s Edge'),
    rel('Brandon Sanderson', 'Shadow\'s Edge')
  )
  assert.equal(d.author, true)
  assert.equal(d.location, false, 'the author already said it')
})

test('diffLocation: a book that gains a series folder says series, not location', () => {
  const d = diffLocation(
    rel('Brent Weeks', 'Shadow\'s Edge'),
    rel('Brent Weeks', 'Night Angel', 'Shadow\'s Edge')
  )
  assert.equal(d.series, true)
  assert.equal(d.location, false)
})

test('diffLocation: a folder nested past every role is still a move', () => {
  // Three roles, four segments: the extra level belongs to no role, so without
  // `location` this book differs in nothing and is reported as correctly filed.
  const d = diffLocation(
    rel('Brandon Sanderson', 'The Stormlight Archive', 'Extras', '01 - The Way of Kings'),
    rel('Brandon Sanderson', 'The Stormlight Archive', '01 - The Way of Kings')
  )
  assert.equal(d.location, true)
  assert.equal(d.changed, true)
  assert.equal(d.structural, true, 'being in the wrong place is never cosmetic')
})

test('describeDiff: a location change has a word for it', () => {
  const d = diffLocation(
    rel('Brandon Sanderson', 'The Stormlight Archive', 'Extras', '01 - The Way of Kings'),
    rel('Brandon Sanderson', 'The Stormlight Archive', '01 - The Way of Kings')
  )
  assert.deepEqual(describeFor(d, audiobooks), ['location'])
})

test('diffVocabulary: the core\'s own components sit ahead of the name\'s parts', () => {
  const { order, labels } = diffVocabulary(audiobooks)
  assert.deepEqual(order, ['author', 'series', 'location', 'name', 'number', 'asin', 'padding', 'title'])
  for (const key of order) assert.equal(typeof labels[key], 'string', `${key} has a label`)
})

// --- a rename no parsed part explains ------------------------------------

test('diffLocation: a title change is reported once, as a title', () => {
  // `name` exists for renames the type's own parser cannot describe; when it
  // can, it should be the one describing them.
  const d = diffLocation(
    rel('Brandon Sanderson', '01 - The Way of Kings'),
    rel('Brandon Sanderson', '01 - Words of Radiance')
  )
  assert.equal(d.title, true)
  assert.equal(d.name, false, 'the title already said it')
})

test('diffLocation: a folder that differs only in spacing is still a rename', () => {
  // The parser trims, so both sides come apart into the same number and title
  // and nothing else would notice the double space.
  const d = diffLocation(
    rel('Brandon Sanderson', '01 -  The Way of Kings'),
    rel('Brandon Sanderson', '01 - The Way of Kings')
  )
  assert.equal(d.name, true)
  assert.equal(d.changed, true)
  assert.equal(d.cosmetic, true, 'for a book, being renamed is not structural')
  assert.deepEqual(describeFor(d, audiobooks), ['folder name'])
})

// --- a type whose parser and roles share names ---------------------------

test('diffLocation: a parsed name never overwrites a path role', () => {
  // Television reads a `show` and a `season` out of an episode's *file name*,
  // and its path roles of the same names are its *folders*. Flattened into one
  // object, one silently overwrote the other and a renamed show folder was
  // reported as an unchanged one.
  const tv = require('../src/main/media/tv')
  const d = diffFor(
    rel('Last of Us', 'season 01', 'S01E03.mkv'),
    rel('The Last of Us', 'Season 01', 'The Last of Us - S01E03 - Long, Long Time.mkv'),
    tv
  )
  assert.equal(d.show, true, 'the show folder changed')
  assert.equal(d.season, true, 'and so did the season folder')
  assert.deepEqual(describeFor(d, tv), [
    'show folder', 'season folder', 'show name in the file', 'episode title',
  ])
})

test('diffLocation: a role that has not changed stays unchanged', () => {
  const tv = require('../src/main/media/tv')
  const d = diffFor(
    rel('The Bear', 'Season 01', 'The.Bear.S01E01.mkv'),
    rel('The Bear', 'Season 01', 'The Bear - S01E01 - System.mkv'),
    tv
  )
  assert.equal(d.show, false)
  assert.equal(d.season, false)
  assert.equal(d.episodeTitle, true, 'only the file was renamed')
})

// --- what a diff is worth keeping -----------------------------------------

test('structure: a stored diff keeps the flags and drops both sides of the comparison', () => {
  // `computeIssues` reads `current` and `proposed` to word an issue — "No year
  // in the folder name" rather than "Wrong year" — and it does that in the
  // same breath as the diff is made. Nothing reads them back out of the
  // database, and kept there they were the single largest thing in it.
  const diff = diffFor(
    path.join('Books', 'Warbreaker'),
    path.join('Brandon Sanderson', 'Warbreaker [B003EZYDBO]'),
    audiobooks
  )
  assert.ok(diff.current && diff.proposed, 'both sides are there for the issue rules')

  const stored = storedDiff(diff)
  assert.equal(stored.current, undefined)
  assert.equal(stored.proposed, undefined)
  assert.equal(stored.author, diff.author, 'every flag survives')
  assert.equal(stored.structural, diff.structural)
  assert.equal(stored.cosmetic, diff.cosmetic)
  assert.equal(stored.changed, diff.changed)
  assert.equal(storedDiff(null), null)
})
