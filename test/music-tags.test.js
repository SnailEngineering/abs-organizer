const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const tags = require('../src/main/media/music/tags')

// A real MP3, small enough to build in a test: an ID3v2.3 header, the frames,
// and one silent MPEG frame so the file is what it claims to be. Reading a
// crafted file end to end is the only way to know the dynamic import, the
// parser and the normalisation all line up.
function syncsafe(n) {
  return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f])
}

function frame(id, text) {
  const data = Buffer.concat([Buffer.from([0x03]), Buffer.from(String(text), 'utf8'), Buffer.from([0])])
  const head = Buffer.alloc(10)
  head.write(id, 0, 'latin1')
  head.writeUInt32BE(data.length, 4)
  return Buffer.concat([head, data])
}

function mp3(frames) {
  const body = Buffer.concat(Object.entries(frames).map(([id, v]) => frame(id, v)))
  const header = Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0]), syncsafe(body.length)])
  const audio = Buffer.alloc(417)
  audio[0] = 0xff; audio[1] = 0xfb; audio[2] = 0x90
  return Buffer.concat([header, body, audio])
}

function tempFile(name, frames) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-tags-'))
  const file = path.join(dir, name)
  fs.writeFileSync(file, frames === null ? Buffer.from('not audio at all') : mp3(frames))
  return file
}

test('tags: a tagged file says who it is by, what it is on and which track it is', async () => {
  const file = tempFile('01 - Come Together.mp3', {
    TIT2: 'Come Together', TPE1: 'The Beatles', TPE2: 'The Beatles',
    TALB: 'Abbey Road', TRCK: '1/17', TPOS: '1/1', TDRC: '1969', TCON: 'Rock',
  })
  const { tags: got, error } = await tags.readTags(file)

  assert.equal(error, null)
  assert.equal(got.title, 'Come Together')
  assert.equal(got.artist, 'The Beatles')
  assert.equal(got.albumArtist, 'The Beatles')
  assert.equal(got.album, 'Abbey Road')
  assert.equal(got.year, '1969')
  assert.equal(got.track, 1)
  assert.equal(got.trackTotal, 17)
  assert.equal(got.disc, 1)
  assert.deepEqual(got.genre, ['Rock'])
  assert.equal(tags.complete(got), true, 'nothing has to be looked up')
})

test('tags: a file that is not really audio reads as untagged rather than throwing', async () => {
  // A truncated download, or a `.mp3` that is really an HTML error page. Some
  // of these the parser rejects and some it reads as a file with nothing in
  // it; either way the scan has to carry on with the path, which is all every
  // other media type ever had.
  const { tags: got } = await tags.readTags(tempFile('broken.mp3', null))
  assert.equal(tags.empty(got), true)
  assert.equal(got.title, null)
})

test('tags: a file that is not there is reported, not thrown', async () => {
  const { tags: got, error } = await tags.readTags('/nowhere/at/all/track.flac')
  assert.ok(error, 'the reason is reported')
  assert.equal(tags.empty(got), true)
})

test('tags: a number arrives however the tagger felt like writing it', () => {
  const n = v => tags.normalizeTags({ track: { no: v } }).track
  assert.equal(n(7), 7)
  assert.equal(n('7'), 7)
  assert.equal(n('07'), 7)
  assert.equal(n('7/12'), 7)
  assert.equal(n(0), null, 'zero is not a track')
  assert.equal(n(''), null)
  assert.equal(n(null), null)
})

test('tags: the year is the four digits at the front of whatever the date is', () => {
  assert.equal(tags.yearOf('1969-09-26'), '1969')
  assert.equal(tags.yearOf('1969'), '1969')
  assert.equal(tags.yearOf(null, 1969), '1969')
  assert.equal(tags.yearOf('', null), null)
})

test('tags: only a real MusicBrainz id is treated as one', () => {
  const id = '1b022e01-4da6-387b-8658-8678046e4cef'
  assert.equal(tags.normalizeTags({ musicbrainz_albumid: id }).releaseId, id)
  assert.equal(tags.normalizeTags({ musicbrainz_albumid: [id] }).releaseId, id, 'a list is how Picard writes it')
  assert.equal(tags.normalizeTags({ musicbrainz_albumid: 'nope' }).releaseId, null)
  assert.equal(tags.normalizeTags({}).releaseId, null)
})

test('tags: what counts as enough to file a track without asking anyone', () => {
  const full = { album: 'Abbey Road', albumArtist: 'The Beatles', track: 1, title: 'Come Together' }
  assert.equal(tags.complete(full), true)
  assert.equal(tags.complete({ ...full, track: null }), false, 'a track with no number cannot be ordered')
  assert.equal(tags.complete({ ...full, album: null }), false)
  assert.equal(tags.complete({ ...full, albumArtist: null, artist: 'The Beatles' }), true,
    'the track artist stands in for the album artist')
})

test('tags: identifying the album is a lower bar than filing the track', () => {
  // The provider can supply a missing title; it cannot supply which record
  // this is.
  const thin = { album: 'Abbey Road', artist: 'The Beatles', track: null, title: null }
  assert.equal(tags.complete(thin), false)
  assert.equal(tags.identifiesAlbum(thin), true)
  assert.equal(tags.identifiesAlbum({ releaseId: 'x' }), true, 'a release id is the whole answer')
  assert.equal(tags.identifiesAlbum({}), false)
})

test('tags: the parser is swappable without the rest of the type knowing', async () => {
  tags.useLibrary({ parseFile: async () => ({ common: { title: 'Stubbed', album: 'A', track: { no: 2 } }, format: {} }) })
  try {
    const { tags: got } = await tags.readTags('/anything.flac')
    assert.equal(got.title, 'Stubbed')
    assert.equal(got.track, 2)
  } finally {
    tags.useLibrary(null)
  }
})
