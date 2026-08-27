const test = require('node:test')
const assert = require('node:assert/strict')

const { parseTrackName, names, sideToDisc } = require('../src/main/media/music/track')
const {
  parseAlbumFolder, discFromFolder, isYear, isLive, isRemaster, isBoxSet, isDiscFolder,
} = require('../src/main/media/music/folder-name')

// `name -> [disc, track, title]`. Twenty years of rippers, all of them in the
// same library.
const TRACKS = [
  // The target shape, and what most media servers write.
  ['01 - Come Together.flac', null, 1, 'Come Together'],
  ['07 - Here Comes the Sun.mp3', null, 7, 'Here Comes the Sun'],

  // The same thing without the separator, or with a dot for one.
  ['01 Come Together.flac', null, 1, 'Come Together'],
  ['01. Come Together.flac', null, 1, 'Come Together'],
  ['02_Something.mp3', null, 2, 'Something'],

  // Multi-disc sets number the disc in front.
  ['1-01 Come Together.mp3', 1, 1, 'Come Together'],
  ['2.05 - Oh! Darling.flac', 2, 5, 'Oh! Darling'],

  // Vinyl sides. A and B are one record, C and D the next.
  ['A1. Come Together.flac', 1, 1, 'Come Together'],
  ['C3 - Something.flac', 2, 3, 'Something'],

  // A rip that got a number and nothing else.
  ['Track 07.mp3', null, 7, ''],
  ['track_03.flac', null, 3, ''],

  // The artist in front of the number, which plenty of rippers do.
  ['Radiohead - 03 - Karma Police.flac', null, 3, 'Karma Police'],
  ['The.Beatles.-.01.-.Come.Together.mp3', null, 1, 'Come Together'],

  // Nothing to go on but a title.
  ['Come Together.mp3', null, null, 'Come Together'],
]

test('track names: the corpus parses to a disc, a track and a title', () => {
  for (const [name, disc, track, title] of TRACKS) {
    const got = parseTrackName(name)
    assert.equal(got.disc, disc, `${name} -> disc`)
    assert.equal(got.track, track, `${name} -> track`)
    assert.equal(got.title, title, `${name} -> title`)
  }
})

test('track names: a year in the title is not a track number', () => {
  // "2112" is an album and a song, and neither is track 2 of disc 1.
  assert.deepEqual(parseTrackName('2112.flac'), { disc: null, track: null, title: '2112' })
  assert.equal(parseTrackName('1979 - Zero.mp3').track, null)
})

test('track names: a band with a number in it is not numbered', () => {
  assert.equal(parseTrackName('Blink 182 - All The Small Things.mp3').track, null)
  assert.equal(parseTrackName('Sum 41 - Fat Lip.mp3').track, null)
})

test('track names: dots only become spaces when they clearly outnumber them', () => {
  // Taking "R.E.M." apart would be worse than leaving a dotted name alone.
  assert.equal(parseTrackName('01 - R.E.M. - Losing My Religion.mp3').title,
    'R.E.M. - Losing My Religion')
})

test('track names: a vinyl side letter maps onto the record it is a side of', () => {
  assert.deepEqual(['A', 'B', 'C', 'D', 'E'].map(sideToDisc), [1, 1, 2, 2, 3])
})

test('track names: a proposed name parses back the way it was written', () => {
  // The diff parses both sides with this same function, so a rendered name
  // that does not round-trip would report every correctly-filed track as
  // needing a change.
  for (const name of ['01 - Come Together.flac', '2-05 - Oh! Darling.flac']) {
    const parsed = parseTrackName(name)
    assert.deepEqual(names.compare(parsed, parseTrackName(name)),
      { discNumber: false, trackNumber: false, trackTitle: false })
  }
})

test('track names: padding is not a difference but a number is', () => {
  assert.equal(names.compare(parseTrackName('1 - A.flac'), parseTrackName('01 - A.flac')).trackNumber, false)
  assert.equal(names.compare(parseTrackName('01 - A.flac'), parseTrackName('02 - A.flac')).trackNumber, true)
})

// --- the album folder -----------------------------------------------------

const ALBUMS = [
  ['1969 - Abbey Road', 'Abbey Road', '1969', null, null],
  ['Abbey Road (1969)', 'Abbey Road', '1969', null, null],
  ['[1969] Abbey Road', 'Abbey Road', '1969', null, null],
  ['Kid A - 2000', 'Kid A', '2000', null, null],
  ['Abbey Road [Deluxe Edition]', 'Abbey Road', null, 'Deluxe Edition', null],
  ['Abbey Road (2019 Remaster)', 'Abbey Road', null, '2019 Remaster', null],
  ['The Beatles - Abbey Road', 'Abbey Road', null, null, 'The Beatles'],
  ['Nevermind [FLAC] [24bit-96kHz]', 'Nevermind', null, null, null],
  ['Nevermind {WEB}', 'Nevermind', null, null, null],
]

test('album folders: the corpus parses to an album, a year and an edition', () => {
  for (const [name, album, year, edition, artist] of ALBUMS) {
    const got = parseAlbumFolder(name)
    assert.equal(got.album, album, `${name} -> album`)
    assert.equal(got.year, year, `${name} -> year`)
    assert.equal(got.edition, edition, `${name} -> edition`)
    assert.equal(got.artist, artist, `${name} -> artist`)
  }
})

test('album folders: a number that is not a year stays in the title', () => {
  assert.deepEqual(parseAlbumFolder('2112'), { album: '2112', year: null, edition: null, artist: null })
  assert.equal(parseAlbumFolder('1999').album, '1999', 'Prince released it, it is not a date')
  assert.equal(parseAlbumFolder('Chapter 3').year, null)
})

test('album folders: the year window is recorded music, not film', () => {
  assert.equal(isYear(1890), true)
  assert.equal(isYear(1889), false)
  assert.equal(isYear(new Date().getFullYear() + 1), true, 'a release can be dated ahead')
  assert.equal(isYear(new Date().getFullYear() + 5), false)
})

test('album folders: the edition survives, because two pressings are two folders', () => {
  // MusicBrainz has an entry per record and a library may hold both. Losing
  // the edition proposes one folder for two albums, which preflight refuses.
  const plain = parseAlbumFolder('Abbey Road')
  const deluxe = parseAlbumFolder('Abbey Road [Deluxe Edition]')
  assert.equal(plain.album, deluxe.album)
  assert.notEqual(plain.edition, deluxe.edition)
})

test('album folders: rip noise is only stripped where it is bracketed', () => {
  // "Flux" and "Web" are albums somewhere, which is why the video types' much
  // longer noise list is not reused here.
  assert.equal(parseAlbumFolder('Flux').album, 'Flux')
  assert.equal(parseAlbumFolder('Web').album, 'Web')
  assert.equal(parseAlbumFolder('Cam').album, 'Cam')
})

test('disc folders: the ways a set names its discs', () => {
  assert.deepEqual(['CD1', 'CD 2', 'Disc 3', 'Disk 2 - The Ballads', 'Volume 2'].map(discFromFolder),
    [1, 2, 3, 2, 2])
  assert.equal(discFromFolder('Abbey Road'), null)
  assert.equal(isDiscFolder('CD1'), true)
  assert.equal(isDiscFolder('Abbey Road'), false)
})

test('album folders: the qualities that make an album an edge case', () => {
  assert.equal(isLive('Live at Leeds'), true)
  assert.equal(isLive('Unplugged in New York'), true)
  assert.equal(isLive('Abbey Road'), false)
  assert.equal(isRemaster('Nevermind (Remastered)'), true)
  assert.equal(isRemaster('Nevermind'), false)
  assert.equal(isBoxSet('The Complete Studio Albums'), true)
  assert.equal(isBoxSet('Led Zeppelin Box Set'), true)
  assert.equal(isBoxSet('Abbey Road'), false)
})
