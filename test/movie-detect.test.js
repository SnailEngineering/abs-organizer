const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { scan } = require('../src/main/scanner')
const detect = require('../src/main/media/movies/detect')

// Real folders in a temp directory, never a real library. `tree` is a list of
// paths: one ending in a file extension is a file, anything else a folder.
function fixture(tree) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-movies-'))
  for (const rel of tree) {
    const full = path.join(root, rel)
    if (path.extname(rel)) {
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, 'video')
    } else {
      fs.mkdirSync(full, { recursive: true })
    }
  }
  return root
}

const walk = root => scan(root, { detectItem: detect.detectItem, strayFiles: detect.strayFiles })
const found = result => result.items.map(i => i.relativePath).sort()
const skipped = result => result.skipped.map(s => s.relativePath).sort()

test('movies: a folder holding a video file is a movie', async () => {
  const root = fixture(['Inception (2010)/Inception.mkv', 'The Matrix (1999)/matrix.mp4'])
  assert.deepEqual(found(await walk(root)), ['Inception (2010)', 'The Matrix (1999)'])
})

test('movies: the year and any id in the name come off the folder with it', async () => {
  const root = fixture(['Inception (2010) {imdb-tt1375666}/f.mkv'])
  const [movie] = (await walk(root)).items
  assert.equal(movie.year, '2010')
  assert.equal(movie.imdbId, 'tt1375666')
})

test('movies: a folder with no video in it is not a movie', async () => {
  const root = fixture(['Some Folder/poster.jpg', 'Empty/'])
  const result = await walk(root)
  assert.deepEqual(found(result), [])
  assert.ok(result.skipped.every(s => s.reason === 'no video files'), 'and it says why')
})

// --- extras ---------------------------------------------------------------

test('movies: an extras folder is not a movie of its own', async () => {
  // Without this every featurette becomes an entry and buries the film.
  const root = fixture([
    'Inception (2010)/Inception.mkv',
    'Inception (2010)/Featurettes/making-of.mkv',
    'Inception (2010)/Behind The Scenes/bts.mkv',
    'Inception (2010)/Deleted Scenes/cut.mkv',
  ])
  assert.deepEqual(found(await walk(root)), ['Inception (2010)'])
})

test('movies: an extras folder is skipped by name even with nothing above it', async () => {
  const root = fixture(['Trailers/one.mkv', 'Featurettes/two.mkv'])
  const result = await walk(root)
  assert.deepEqual(found(result), [])
  assert.deepEqual(skipped(result), ['Featurettes', 'Trailers'])
})

test('movies: a sample or a trailer beside the film is not the film', async () => {
  const root = fixture([
    'Some Movie (2019)/some.movie.sample.mkv',
    'Some Movie (2019)/some-movie-trailer.mp4',
  ])
  const result = await walk(root)
  assert.deepEqual(found(result), [], 'a folder holding only a sample is not a movie')
})

test('movies: a sample does not stop the real film being found', async () => {
  const root = fixture([
    'Some Movie (2019)/Some Movie.mkv',
    'Some Movie (2019)/sample.mkv',
  ])
  assert.deepEqual(found(await walk(root)), ['Some Movie (2019)'])
})

// --- ripped discs ---------------------------------------------------------

test('movies: a ripped disc is one movie, not a folder of nothing', async () => {
  const root = fixture(['Casablanca (1942)/VIDEO_TS/VTS_01_1.VOB'])
  const result = await walk(root)
  assert.deepEqual(found(result), ['Casablanca (1942)'])
  assert.equal(result.items[0].discRip, true)
})

// --- shelves --------------------------------------------------------------

test('movies: a shelf of movies is walked through, not treated as one movie', async () => {
  const root = fixture([
    'Action/Die Hard (1988)/dh.mkv',
    'Sci-Fi/Arrival (2016)/arrival.mkv',
  ])
  assert.deepEqual(found(await walk(root)),
    [path.join('Action', 'Die Hard (1988)'), path.join('Sci-Fi', 'Arrival (2016)')])
})

test('movies: a loose film on a shelf never hides the shelf', async () => {
  // A folder with both video files and real subfolders. Calling it one movie
  // would swallow everything under it, so the walk goes on and the loose file
  // is reported instead.
  const root = fixture([
    'Action/Die Hard (1988)/dh.mkv',
    'Action/Speed (1994).mkv',
  ])
  const result = await walk(root)
  assert.deepEqual(found(result), [path.join('Action', 'Die Hard (1988)')])
  assert.ok(
    result.skipped.some(s => s.relativePath === path.join('Action', 'Speed (1994).mkv')),
    'the loose film is reported, not dropped'
  )
})

// --- flat libraries -------------------------------------------------------

test('movies: films loose at the library root are reported, with a reason', async () => {
  // Phase 7 is what can fix these. Reporting them now is the difference
  // between a flat library looking empty and looking like work to do.
  const root = fixture(['Inception (2010).mkv', 'The Matrix (1999).mp4'])
  const result = await walk(root)
  assert.deepEqual(found(result), [])
  assert.deepEqual(skipped(result), ['Inception (2010).mkv', 'The Matrix (1999).mp4'])
  assert.ok(result.skipped.every(s => /loose video file/.test(s.reason)))
})

test('movies: a film inside its own folder is never called loose', async () => {
  const root = fixture(['Inception (2010)/Inception.mkv'])
  assert.deepEqual(skipped(await walk(root)), [])
})

test('movies: a stray that is not video is not reported as a loose film', async () => {
  const root = fixture(['readme.txt', 'poster.jpg', 'Inception (2010)/f.mkv'])
  assert.deepEqual(skipped(await walk(root)), [])
})

// --- preflight's question -------------------------------------------------

test('movies: preflight can ask whether a folder is itself a movie', async () => {
  const root = fixture(['Inception (2010)/Inception.mkv', 'Shelf/Sub/'])
  const entriesOf = rel => fs.readdirSync(path.join(root, rel), { withFileTypes: true })
  assert.equal(detect.looksLikeItemFolder(entriesOf('Inception (2010)')), true)
  assert.equal(detect.looksLikeItemFolder(entriesOf('Shelf')), false)
})
