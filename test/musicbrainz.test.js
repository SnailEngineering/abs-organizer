const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const mb = require('../src/main/media/music/musicbrainz')
const music = require('../src/main/media/music')
const { TEMPLATES } = require('../src/main/media/music/layout')

const ROOT = path.sep === '/' ? '/music' : 'C:\\music'
const join = (...p) => p.join(path.sep)

// MusicBrainz's own shape, as `/ws/2/release` returns it.
const RAW = {
  id: '1b022e01-4da6-387b-8658-8678046e4cef',
  title: 'Abbey Road',
  date: '1969-09-26',
  disambiguation: '',
  'release-group': { id: '8e739ee4-77b5-3e4e-9d33-1c8b0e0f4e8e', 'first-release-date': '1969-09-26' },
  'artist-credit': [{ name: 'The Beatles', artist: { id: 'b10bbbfc', name: 'The Beatles' } }],
  media: [{
    position: 1,
    'track-count': 3,
    tracks: [
      { position: 1, number: '1', title: 'Come Together', recording: { id: 'r1' } },
      { position: 2, number: '2', title: 'Something', recording: { id: 'r2' } },
      { position: 3, number: '3', title: "Maxwell's Silver Hammer", recording: { id: 'r3' } },
    ],
  }],
}

function trackItem(over = {}) {
  const name = over.folderName ?? '01 - Come Together.flac'
  return {
    path: join(ROOT, 'The Beatles', 'Abbey Road', name),
    relativePath: join('The Beatles', 'Abbey Road', name),
    segments: ['The Beatles', 'Abbey Road', name],
    folderName: name,
    depth: 2,
    kind: 'file',
    disc: 1,
    track: 1,
    trackTitle: 'Come Together',
    tags: {},
    album: { albumArtist: 'The Beatles', album: 'Abbey Road', year: '1969', discTotal: 1 },
    ...over,
  }
}

const fullTags = (over = {}) => ({
  album: 'Abbey Road', albumArtist: 'The Beatles', artist: 'The Beatles',
  track: 1, title: 'Come Together', year: '1969', disc: 1, discTotal: 1,
  releaseId: null, ...over,
})

// --- normalising a release ------------------------------------------------

test('musicbrainz: a release comes back as an album with its discs and tracks', () => {
  const release = mb.normalizeRelease(RAW)
  assert.equal(release.releaseId, RAW.id)
  assert.equal(release.album, 'Abbey Road')
  assert.equal(release.albumArtist, 'The Beatles')
  assert.equal(release.year, '1969')
  assert.equal(release.discTotal, 1)
  assert.equal(release.trackTotal, 3)
  assert.equal(release.discs[0].tracks[1].title, 'Something')
  assert.match(release.coverUrl, /coverartarchive\.org/)
})

test('musicbrainz: a credit with joining words is the whole phrase', () => {
  // "Artist feat. Other" arrives as several credits with the words between
  // them, and the record is filed under all of it.
  assert.equal(mb.creditName([
    { name: 'Run-D.M.C.', joinphrase: ' feat. ' },
    { name: 'Aerosmith' },
  ]), 'Run-D.M.C. feat. Aerosmith')
  assert.equal(mb.creditName([]), null)
  assert.equal(mb.creditName(undefined), null)
})

test('musicbrainz: the pressing survives, because two of them are two folders', () => {
  const deluxe = mb.normalizeRelease({ ...RAW, disambiguation: 'deluxe edition' })
  assert.equal(deluxe.edition, 'deluxe edition')
  assert.equal(mb.normalizeRelease(RAW).edition, null, 'an ordinary pressing has none')
})

// --- scoring --------------------------------------------------------------

test('musicbrainz: the artist agreeing is what separates one Greatest Hits from another', () => {
  const candidate = mb.normalizeRelease(RAW)
  const withArtist = mb.scoreRelease('Abbey Road', 'The Beatles', candidate)
  const withoutArtist = mb.scoreRelease('Abbey Road', null, candidate)
  const wrongArtist = mb.scoreRelease('Abbey Road', 'Pink Floyd', candidate)

  assert.equal(withArtist, 1)
  assert.ok(withoutArtist < withArtist)
  assert.ok(wrongArtist < withoutArtist, 'a mismatch is a penalty, not a refusal')
  assert.ok(wrongArtist > 0, 'a folder filed under the wrong artist is what we are here for')
})

test('musicbrainz: a title the folder abbreviates still matches', () => {
  const candidate = mb.normalizeRelease({ ...RAW, title: 'Abbey Road (Super Deluxe)' })
  assert.ok(mb.scoreRelease('Abbey Road', 'The Beatles', candidate) >= 0.8)
})

// --- placing a track on a release -----------------------------------------

test('musicbrainz: a numbered track is placed by its number, not its name', () => {
  const release = mb.normalizeRelease(RAW)
  const placed = mb.placeTrack(trackItem({ track: 2, trackTitle: 'whatever the file says' }), release)
  assert.equal(placed.track, 2)
  assert.equal(placed.title, 'Something')
})

test('musicbrainz: a track with no number at all is found by its title', () => {
  // The one place guessing beats giving up — and only when nothing numbered it.
  const release = mb.normalizeRelease(RAW)
  const placed = mb.placeTrack(trackItem({ track: null, trackTitle: 'Maxwells Silver Hammer' }), release)
  assert.equal(placed.track, 3)
})

test('musicbrainz: a track numbered past the end of the record is not placed', () => {
  const release = mb.normalizeRelease(RAW)
  assert.equal(mb.placeTrack(trackItem({ track: 99 }), release), null)
})

test('musicbrainz: a track is placed on the disc it says it is on', () => {
  const twoDiscs = mb.normalizeRelease({
    ...RAW,
    media: [
      { position: 1, 'track-count': 1, tracks: [{ position: 1, title: 'Side one' }] },
      { position: 2, 'track-count': 1, tracks: [{ position: 1, title: 'Side two' }] },
    ],
  })
  assert.equal(mb.placeTrack(trackItem({ disc: 2, track: 1 }), twoDiscs).title, 'Side two')
  assert.equal(mb.placeTrack(trackItem({ disc: 1, track: 1 }), twoDiscs).title, 'Side one')
})

// --- stage one: the tags --------------------------------------------------

test('musicbrainz: a fully tagged track asks nobody anything', async () => {
  // The whole reason a music library ever finishes. Eighteen thousand tracks
  // at one request a second is five hours.
  const item = trackItem({ tags: fullTags() })
  const cache = { getById: () => { throw new Error('no lookup should happen') },
    getBySearch: () => { throw new Error('no search should happen') } }

  const { metadata, matchScore, fromCache } = await mb.fetchMetadata(item, cache)
  assert.equal(metadata.source, 'tags')
  assert.equal(metadata.album, 'Abbey Road')
  assert.equal(metadata.albumArtist, 'The Beatles')
  assert.equal(metadata.track, 1)
  assert.equal(metadata.title, 'Come Together')
  assert.equal(matchScore, 1)
  assert.equal(fromCache, true, 'no request was made, which is what the caller counts')
})

test('musicbrainz: tags that stop short of a number do not settle it', async () => {
  // A track with no number cannot be put in order, so this one goes on to
  // stage two rather than being filed by a title alone.
  const item = trackItem({ track: null, tags: fullTags({ track: null }) })
  let searched = false
  const cache = { getById: () => null, getBySearch: () => { searched = true; return { notFound: true, matchScore: 0 } } }

  await mb.fetchMetadata(item, cache)
  assert.equal(searched, true)
})

// --- stage two: the provider ----------------------------------------------

test('musicbrainz: a cached release names every track on it without asking again', async () => {
  // One search and one lookup per record, however many tracks are on it.
  const release = mb.normalizeRelease(RAW)
  let searches = 0
  const cache = {
    getById: () => null,
    getBySearch: () => { searches++; return { metadata: release, matchScore: 0.95 } },
    setBySearch: () => {}, setById: () => {},
  }

  const first = await mb.fetchMetadata(trackItem({ track: 1, tags: {} }), cache)
  const second = await mb.fetchMetadata(trackItem({ track: 2, tags: {} }), cache)

  assert.equal(searches, 2, 'the cache is consulted per track')
  assert.equal(first.metadata.title, 'Come Together')
  assert.equal(second.metadata.title, 'Something')
  assert.equal(second.metadata.source, 'musicbrainz')
  assert.equal(first.metadata.trackId, `${RAW.id}-d1t1`)
})

test('musicbrainz: a record nobody has heard of still files a track its tags can place', async () => {
  // Half an answer beats none: a track that knows its number and its record
  // can be named even where no database has the record.
  const item = trackItem({ track: 4, tags: fullTags({ track: 4, title: 'Oh! Darling', album: 'Some Bootleg' }) })
  item.album = { albumArtist: 'The Beatles', album: 'Some Bootleg', year: null, discTotal: 1 }
  item.trackTitle = 'Oh! Darling'
  const cache = { getById: () => null, getBySearch: () => ({ notFound: true, matchScore: 0.1 }), setBySearch: () => {} }

  const { metadata } = await mb.fetchMetadata({ ...item, tags: { ...item.tags, title: 'Oh! Darling' } }, cache)
  assert.equal(metadata.source, 'tags')
  assert.equal(metadata.track, 4)
})

test('musicbrainz: a track with neither tags nor a number gets no proposal at all', async () => {
  const item = trackItem({ track: null, trackTitle: '', tags: {}, album: { albumArtist: null, album: '', year: null } })
  const cache = { getById: () => null, getBySearch: () => null, setBySearch: () => {} }
  const { metadata } = await mb.fetchMetadata(item, cache)
  assert.equal(metadata, null)
})

test('musicbrainz: a release id in the tags is the whole answer', async () => {
  const release = mb.normalizeRelease(RAW)
  let searched = false
  const cache = {
    getById: id => (id === RAW.id ? { metadata: release } : null),
    getBySearch: () => { searched = true; return null },
    setById: () => {}, setBySearch: () => {},
  }
  const item = trackItem({ track: 2, tags: fullTags({ releaseId: RAW.id, track: null }) })

  const { metadata } = await mb.fetchMetadata({ ...item, track: 2 }, cache)
  assert.equal(searched, false, 'nothing has to be searched for')
  assert.equal(metadata.title, 'Something')
  assert.equal(metadata.releaseId, RAW.id)
})

test('musicbrainz: an album name cannot break out of the query it is put in', () => {
  // The search endpoint speaks Lucene. A quote inside a term would end it
  // early and everything after it would be read as syntax.
  assert.equal(mb.term('Nevermind'), '"Nevermind"')
  assert.equal(mb.term('Nevermind" OR *'), '"Nevermind  OR *"')
  assert.equal(mb.term('AC\\DC'), '"AC DC"')
  assert.equal(mb.term(null), '""')
})

// --- the proposal ---------------------------------------------------------

test('musicbrainz: a proposal is the artist, the album and the track, and keeps its extension', () => {
  const release = mb.normalizeRelease(RAW)
  const metadata = mb.fromRelease(trackItem(), release, { disc: 1, track: 1, title: 'Come Together' })
  const built = mb.buildProposal(trackItem(), metadata, ROOT, { pattern: TEMPLATES[0].pattern })

  assert.equal(built.proposedPath, join(ROOT, 'The Beatles', '1969 - Abbey Road', '01 - Come Together.flac'))
})

test('musicbrainz: only a record with more than one disc writes the disc into a name', () => {
  const one = mb.buildProposal(trackItem(), { albumArtist: 'A', album: 'B', track: 4, disc: 1, discTotal: 1, title: 'T' }, ROOT, {})
  const two = mb.buildProposal(trackItem(), { albumArtist: 'A', album: 'B', track: 4, disc: 2, discTotal: 2, title: 'T' }, ROOT, {})

  assert.match(one.proposedPath, /04 - T\.flac$/)
  assert.match(two.proposedPath, /2-04 - T\.flac$/)
})

test('musicbrainz: a track nothing knows the name of is called by its number alone', () => {
  // Not "04 - .flac". The separator belongs to the title and goes with it.
  const built = mb.buildProposal(trackItem(), { albumArtist: 'A', album: 'B', track: 4, disc: 1, discTotal: 1, title: '' }, ROOT, {})
  assert.match(built.proposedPath, /04\.flac$/)
})

test('musicbrainz: a track already carrying its title keeps the spelling it has', () => {
  // The provider and the tagger disagree about punctuation, and churning a
  // correct name into a differently-punctuated one touches every file on the
  // record and fixes nothing.
  const item = trackItem({ folderName: '01 - Come Together.flac' })
  const metadata = { albumArtist: 'The Beatles', album: 'Abbey Road', year: '1969', track: 1, disc: 1, discTotal: 1, title: 'Come Together!' }
  const { proposal, diff } = music.propose(item, metadata, ROOT, { pattern: TEMPLATES[0].pattern })

  assert.match(proposal.proposedPath, /01 - Come Together\.flac$/)
  assert.equal(diff.trackTitle, false)
})

test('musicbrainz: confidence follows how the answer was arrived at', () => {
  const tagged = { source: 'tags', track: 1 }
  const item = trackItem({ tags: fullTags({ releaseId: RAW.id }) })
  assert.equal(mb.buildProposal(item, tagged, ROOT, {}).confidence, 1, 'tagged by Picard')
  assert.equal(mb.buildProposal(trackItem(), tagged, ROOT, {}).confidence, 0.9, 'tagged by something')
  assert.equal(mb.buildProposal(trackItem(), { source: 'musicbrainz' }, ROOT, { matchScore: 0.8 }).confidence, 0.8)
})
