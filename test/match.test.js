const test = require('node:test')
const assert = require('node:assert/strict')

const { similarity, scoreCandidate, rankCandidates, compact } = require('../src/main/match')
const { cleanTitle } = require('../src/main/media/audiobooks/audnexus')

test('compact: strips spacing, punctuation and case', () => {
  assert.equal(compact("The Emperor's Blades"), 'theemperorsblades')
  assert.equal(compact('  Free the Darkness! '), 'freethedarkness')
})

test('similarity: identical strings score 1', () => {
  assert.equal(similarity('Oathbringer', 'Oathbringer'), 1)
})

test('similarity: ignores lost word boundaries', () => {
  // The documented run-together anomaly pattern must still match its book.
  assert.equal(similarity('FreetheDarkness', 'Free the Darkness'), 1)
  assert.ok(similarity('theemporersblades', "The Emperor's Blades") > 0.8)
})

test('similarity: unrelated titles score low', () => {
  assert.ok(similarity('Free the Darkness', 'Dark Tidings') < 0.5)
  assert.equal(similarity('', 'anything'), 0)
})

test('scoreCandidate: a matching author corroborates', () => {
  const candidate = { title: 'Warbreaker', authors: ['Brandon Sanderson'] }
  const withAuthor = scoreCandidate({ title: 'Warbreaker', author: 'Brandon Sanderson' }, candidate)
  const wrongAuthor = scoreCandidate({ title: 'Warbreaker', author: 'Terry Pratchett' }, candidate)
  assert.ok(withAuthor > wrongAuthor)
  assert.equal(withAuthor, 1)
})

test('scoreCandidate: matches a folder name against title plus subtitle', () => {
  const candidate = {
    title: 'Free the Darkness',
    subtitle: "King's Dark Tidings, Book 1",
    authors: ['Kel Kade'],
  }
  const score = scoreCandidate({ title: 'FreetheDarknessKingsDarkTidingsBook1', author: null }, candidate)
  assert.ok(score > 0.5, `expected > 0.5, got ${score}`)
})

test('scoreCandidate: a folder name that is a prefix of the official title still matches', () => {
  const candidate = { title: 'Oathbringer: Book Three of the Stormlight Archive', authors: ['Brandon Sanderson'] }
  const score = scoreCandidate({ title: 'Oathbringer', author: 'Brandon Sanderson' }, candidate)
  assert.ok(score > 0.8, `expected > 0.8, got ${score}`)
})

test('scoreCandidate: a plausible-but-wrong hit stays under the auto-match bar', () => {
  const wrong = { title: 'Dark Tidings', authors: ["Ryan O'Neill"] }
  const score = scoreCandidate({ title: 'Freethe Darkness Kings Dark Tidings Book1', author: null }, wrong)
  assert.ok(score < 0.5, `expected < 0.5, got ${score}`)
})

test('rankCandidates: best match sorts first and carries its score', () => {
  const ranked = rankCandidates({ title: 'theemporersblades', author: null }, [
    { title: 'The Providence of Fire', authors: ['Brian Staveley'] },
    { title: "The Emperor's Blades", authors: ['Brian Staveley'] },
  ])
  assert.equal(ranked[0].title, "The Emperor's Blades")
  assert.ok(ranked[0].matchScore > ranked[1].matchScore)
})

test('cleanTitle: strips the documented folder-name damage', () => {
  assert.equal(cleanTitle('01 - Nice Dragons Finish Last [B00OINDP7O]'), 'Nice Dragons Finish Last')
  assert.equal(cleanTitle('FreetheDarknessKingsDarkTidingsBook1'), 'Freethe Darkness Kings Dark Tidings Book 1')
  assert.equal(cleanTitle('SomeTitle_ep6'), 'Some Title')
  assert.equal(cleanTitle('2.5 - Edgedancer'), 'Edgedancer')
})

test('cleanTitle: separates digits run into words', () => {
  assert.equal(cleanTitle('Volume2'), 'Volume 2')
  assert.equal(cleanTitle('Book1Title'), 'Book 1 Title')
})
