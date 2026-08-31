const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { scan } = require('../src/main/scanner')
const detect = require('../src/main/media/music/detect')
const { classifyAll, summarise } = require('../src/main/media/music/classifier')
const tags = require('../src/main/media/music/tags')

function fixture(tree) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-music-'))
  for (const rel of tree) {
    const full = path.join(root, rel)
    if (path.extname(rel)) {
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, 'audio')
    } else {
      fs.mkdirSync(full, { recursive: true })
    }
  }
  return root
}

const walk = root => scan(root, { detectItem: detect.detectItem, filesIn: detect.filesIn })
const found = result => result.items.map(i => i.relativePath).sort()
const rel = (...p) => p.join(path.sep)
const skippedFor = (result, name) =>
  result.skipped.find(s => s.relativePath.endsWith(name))?.reason

test('music: every audio file under an artist is a track', async () => {
  const root = fixture([
    'The Beatles/Abbey Road/01 - Come Together.flac',
    'The Beatles/Abbey Road/02 - Something.flac',
    'Radiohead/Kid A/01 - Everything In Its Right Place.flac',
  ])
  const result = await walk(root)

  assert.deepEqual(found(result), [
    rel('Radiohead', 'Kid A', '01 - Everything In Its Right Place.flac'),
    rel('The Beatles', 'Abbey Road', '01 - Come Together.flac'),
    rel('The Beatles', 'Abbey Road', '02 - Something.flac'),
  ])
  assert.ok(result.items.every(i => i.kind === 'file'), 'a track is a file, not a folder')
})

test('music: no folder is ever a track', async () => {
  const root = fixture(['The Beatles/Abbey Road/01 - Come Together.flac'])
  const result = await walk(root)
  assert.ok(result.items.every(i => i.kind === 'file'))
  assert.equal(result.items.length, 1)
})

test('music: a disc folder is flattened away, but its number is kept', async () => {
  // Both media servers read a multi-disc album from the track names in one
  // album folder, so the disc travels in the name rather than in a path role.
  const root = fixture([
    'Pink Floyd/The Wall/CD1/01 - In the Flesh.flac',
    'Pink Floyd/The Wall/CD2/01 - Hey You.flac',
  ])
  const result = await walk(root)
  const [one, two] = result.items.sort((a, b) => a.relativePath.localeCompare(b.relativePath))

  assert.equal(one.albumFolder, 'The Wall', 'the album is the folder above the disc')
  assert.equal(one.discFolder, 'CD1')
  assert.equal(one.folderDisc, 1)
  assert.equal(two.folderDisc, 2)
  assert.equal(detect.albumKeyOf(one), detect.albumKeyOf(two), 'both discs are one album')
})

test('music: a track at the library root is reported, not guessed at', async () => {
  // There is no artist folder to say who it is by, and a track with weak tags
  // would be filed under whatever its file name happened to look like.
  const root = fixture(['loose.mp3', 'The Beatles/Abbey Road/01 - Come Together.flac'])
  const result = await walk(root)

  assert.deepEqual(found(result), [rel('The Beatles', 'Abbey Road', '01 - Come Together.flac')])
  assert.equal(skippedFor(result, 'loose.mp3'), 'not inside an artist folder')
})

test('music: what a ripper leaves beside the music is not music', async () => {
  const root = fixture([
    'The Beatles/Abbey Road/01 - Come Together.flac',
    'The Beatles/Abbey Road/folder.jpg',
    'The Beatles/Abbey Road/Abbey Road.log',
    'The Beatles/Abbey Road/Scans/back.png',
  ])
  const result = await walk(root)
  assert.deepEqual(found(result), [rel('The Beatles', 'Abbey Road', '01 - Come Together.flac')])
})

test('music: an audiobook container is not a track', async () => {
  // A music library pointed at a shared drive must not start renaming books
  // into track order.
  const root = fixture(['Brandon Sanderson/Warbreaker/Warbreaker.m4b'])
  const result = await walk(root)
  assert.deepEqual(found(result), [])
})

test('music: a track carries the files named after it', async () => {
  const root = fixture([
    'The Beatles/Abbey Road/01 - Come Together.flac',
    'The Beatles/Abbey Road/01 - Come Together.lrc',
    'The Beatles/Abbey Road/02 - Something.flac',
  ])
  const result = await walk(root)
  const first = result.items.find(i => i.folderName.startsWith('01'))
  assert.deepEqual(first.sidecars, ['01 - Come Together.lrc'])
})

test('music: an empty folder is reported, not walked forever', async () => {
  const root = fixture(['The Beatles/Abbey Road/', 'The Beatles/Abbey Road/01 - x.flac', 'Nobody/'])
  const result = await walk(root)
  assert.equal(skippedFor(result, 'Nobody'), 'no audio files')
})

// --- what a folder of tracks amounts to -----------------------------------

// The tags a fixture pretends its files have, so the classifier can be
// exercised without writing real audio to disk for every case.
function withStubbedTags(byName, { onRead } = {}) {
  tags.useLibrary({
    parseFile: async file => {
      onRead?.(file)
      const common = byName[path.basename(file)] ?? {}
      return { common, format: {} }
    },
  })
}

test.afterEach(() => tags.useLibrary(null))

async function classifyFixture(tree, tagsByName = {}) {
  withStubbedTags(tagsByName)
  const root = fixture(tree)
  const { items } = await walk(root)
  return classifyAll(items)
}

const byName = (items, name) => items.find(i => i.folderName === name)

test('music: tags decide who an album is by, not the folder', async () => {
  // The path is what twenty years of copying between drives has mangled. The
  // tags were written once by whatever ripped the disc.
  const items = await classifyFixture(
    ['beatles/abbey road/01 - come together.flac'],
    { '01 - come together.flac': { albumartist: 'The Beatles', album: 'Abbey Road', title: 'Come Together', track: { no: 1 } } }
  )
  assert.equal(items[0].album.albumArtist, 'The Beatles')
  assert.equal(items[0].album.album, 'Abbey Road')
  assert.equal(items[0].track, 1)
  assert.equal(items[0].trackTitle, 'Come Together')
  assert.equal(items[0].classification, 'clean')
})

test('music: an album whose tracks cannot agree who they are by is a compilation', async () => {
  const items = await classifyFixture([
    'Various/Now 40/01 - a.flac', 'Various/Now 40/02 - b.flac', 'Various/Now 40/03 - c.flac',
  ], {
    '01 - a.flac': { artist: 'Blur', album: 'Now 40', title: 'a', track: { no: 1 } },
    '02 - b.flac': { artist: 'Oasis', album: 'Now 40', title: 'b', track: { no: 2 } },
    '03 - c.flac': { artist: 'Pulp', album: 'Now 40', title: 'c', track: { no: 3 } },
  })
  assert.equal(items[0].album.variousArtists, true)
  assert.equal(items[0].album.albumArtist, 'Various Artists')
  assert.equal(items[0].classification, 'various_artists')
})

test('music: the compilation flag says so even when one artist wrote the record', async () => {
  const items = await classifyFixture(
    ['Various/OST/01 - a.flac'],
    { '01 - a.flac': { artist: 'Hans Zimmer', album: 'OST', title: 'a', track: { no: 1 }, compilation: true } }
  )
  assert.equal(items[0].album.variousArtists, true)
})

test('music: two discs in one folder are one album, and it is a multi-disc one', async () => {
  const items = await classifyFixture([
    'Pink Floyd/The Wall/CD1/01 - In the Flesh.flac',
    'Pink Floyd/The Wall/CD2/01 - Hey You.flac',
  ], {
    '01 - In the Flesh.flac': { albumartist: 'Pink Floyd', album: 'The Wall', title: 'In the Flesh', track: { no: 1 }, disk: { no: 1, of: 2 } },
    '01 - Hey You.flac': { albumartist: 'Pink Floyd', album: 'The Wall', title: 'Hey You', track: { no: 1 }, disk: { no: 2, of: 2 } },
  })
  assert.equal(items.length, 2)
  assert.ok(items.every(i => i.classification === 'multi_disc'))
  assert.equal(items[0].album.discTotal, 2)
  assert.equal(items.find(i => i.discFolder === 'CD2').disc, 2)
})

test('music: a disc folder alone says the disc, when nothing else does', async () => {
  const items = await classifyFixture(
    ['Pink Floyd/The Wall/CD2/01 - Hey You.flac'],
    { '01 - Hey You.flac': { album: 'The Wall', artist: 'Pink Floyd', title: 'Hey You', track: { no: 1 } } }
  )
  assert.equal(items[0].disc, 2, 'the folder is the only thing that said so')
})

test('music: a track nothing can number is reported rather than placed', async () => {
  // Filing it as some other track is worse than leaving it where it is.
  const items = await classifyFixture(
    ['The Beatles/Abbey Road/Come Together.flac'],
    { 'Come Together.flac': { album: 'Abbey Road', albumartist: 'The Beatles', title: 'Come Together' } }
  )
  assert.equal(items[0].track, null)
  assert.equal(items[0].classification, 'unnumbered')
})

test('music: a rip with no tags at all falls back to the path, and says so', async () => {
  const items = await classifyFixture(['The Beatles/1969 - Abbey Road/01 - Come Together.flac'], {})
  assert.equal(items[0].classification, 'untagged')
  assert.equal(items[0].album.album, 'Abbey Road', 'read off the folder')
  assert.equal(items[0].album.year, '1969')
  assert.equal(items[0].album.albumArtist, 'The Beatles', 'read off the folder above')
  assert.equal(items[0].track, 1, 'read off the file name')
})

test('music: a track loose in an artist folder has no album folder', async () => {
  const items = await classifyFixture(
    ['The Beatles/01 - Come Together.flac'],
    { '01 - Come Together.flac': { album: 'Abbey Road', albumartist: 'The Beatles', title: 'Come Together', track: { no: 1 } } }
  )
  assert.equal(items[0].classification, 'no_album_folder')
})

test('music: a box set and a two-disc album have the same shape and different names', async () => {
  const box = await classifyFixture(
    ['Led Zeppelin/The Complete Studio Albums/CD1/01 - Good Times Bad Times.flac'],
    { '01 - Good Times Bad Times.flac': { albumartist: 'Led Zeppelin', album: 'The Complete Studio Albums', title: 'Good Times Bad Times', track: { no: 1 } } }
  )
  assert.equal(box[0].classification, 'box_set')
})

test('music: a live album and a remaster are each their own edge case', async () => {
  const live = await classifyFixture(
    ['The Who/Live at Leeds/01 - Heaven and Hell.flac'],
    { '01 - Heaven and Hell.flac': { albumartist: 'The Who', album: 'Live at Leeds', title: 'Heaven and Hell', track: { no: 1 } } }
  )
  assert.equal(live[0].classification, 'live')

  const remaster = await classifyFixture(
    ['Nirvana/Nevermind (Remastered)/01 - Smells Like Teen Spirit.flac'],
    { '01 - Smells Like Teen Spirit.flac': { albumartist: 'Nirvana', album: 'Nevermind (Remastered)', title: 'Smells Like Teen Spirit', track: { no: 1 } } }
  )
  assert.equal(remaster[0].classification, 'remaster')
})

test('music: one album is summarised once, however many tracks are on it', () => {
  // The whole reason tracks are grouped before they are classified: a hundred
  // tracks of one box set must not become a hundred answers to the same
  // question, nor a hundred lookups later on.
  const track = (n, over = {}) => ({
    folderName: `${String(n).padStart(2, '0')} - t${n}.flac`,
    albumFolder: 'Abbey Road', segments: ['The Beatles', 'Abbey Road', `x${n}.flac`],
    tags: { albumArtist: 'The Beatles', album: 'Abbey Road', track: n, title: `t${n}`, year: '1969', ...over },
  })
  const album = summarise([track(1), track(2), track(3)])
  assert.equal(album.trackCount, 3)
  assert.equal(album.albumArtist, 'The Beatles')
  assert.equal(album.year, '1969')
  assert.equal(album.multiDisc, false)
})

test('music: cancelling mid tag-read does not crash on the untouched tail', async () => {
  // mapPool used to leave a hole for every track whose tag read never
  // started; classifyAll's `for...of` over that array then dereferenced
  // `undefined` in albumKeyOf and threw. Cancel is a normal thing to do
  // partway through reading eighteen thousand files' tags.
  const names = Array.from({ length: 6 }, (_, i) => `${String(i + 1).padStart(2, '0')} - t.flac`)
  let reads = 0
  withStubbedTags(
    Object.fromEntries(names.map((n, i) => [
      n, { albumartist: 'The Beatles', album: 'Abbey Road', title: `t${i}`, track: { no: i + 1 } },
    ])),
    { onRead: () => { reads++ } }
  )
  const root = fixture(names.map(n => path.join('The Beatles', 'Abbey Road', n)))
  const { items } = await walk(root)

  const out = await classifyAll(items, { concurrency: 1, isCancelled: () => reads >= 2 })

  assert.ok(out.length > 0 && out.length < items.length, 'the unread tail is dropped, not kept as holes')
  assert.ok(out.every(i => i !== undefined))
})
