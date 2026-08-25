const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const { parseBookFolder, diffLocation, describeDiff, sameNumber } = require('../src/main/structure')

const rel = (...p) => p.join(path.sep)

test('parseBookFolder: splits number, title and ASIN', () => {
  assert.deepEqual(parseBookFolder('01 - The Way of Kings [B003P2WO5E]'), {
    number: '01', title: 'The Way of Kings', asin: 'B003P2WO5E',
  })
})

test('parseBookFolder: standalone with ASIN', () => {
  assert.deepEqual(parseBookFolder('Warbreaker [B003EZYDBO]'), {
    number: null, title: 'Warbreaker', asin: 'B003EZYDBO',
  })
})

test('parseBookFolder: bare title', () => {
  assert.deepEqual(parseBookFolder('Bloodline'), { number: null, title: 'Bloodline', asin: null })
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
