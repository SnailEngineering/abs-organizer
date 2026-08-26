const test = require('node:test')
const assert = require('node:assert/strict')

const { parseMovieFolder, compare, names, isYear } = require('../src/main/media/movies/folder-name')

// A corpus of shapes a real movie library actually holds. Each row is
// `name -> [title, year, edition]`, because those three are what a proposal is
// built from and everything else in the name is about the file.
const CORPUS = [
  // The target shape, and the shapes a media server writes.
  ['Inception (2010)', 'Inception', '2010', null],
  ['Inception (2010) {imdb-tt1375666}', 'Inception', '2010', null],
  ['Inception (2010) [tmdbid-27205]', 'Inception', '2010', null],
  ['Inception [2010]', 'Inception', '2010', null],

  // Scene releases: dots for spaces, everything after the year is the file.
  ['Inception.2010.1080p.BluRay.x264-SPARKS', 'Inception', '2010', null],
  ['The.Matrix.1999.2160p.UHD.BluRay.x265-TERMINAL', 'The Matrix', '1999', null],
  ['Arrival.2016.1080p.WEB-DL.DD5.1.H264-FGT', 'Arrival', '2016', null],
  ['Parasite_2019_1080p_BluRay_x264', 'Parasite', '2019', null],
  ['Whiplash 2014 720p BRRip XviD AC3-EVO', 'Whiplash', '2014', null],

  // Torrent-site decoration.
  ['Blade Runner 2049 (2017) [1080p] [BluRay] [YTS.MX]', 'Blade Runner 2049', '2017', null],
  ['Dune Part Two 2024 2160p WEBRip DDP5.1 Atmos HDR x265', 'Dune Part Two', '2024', null],

  // Editions are part of what the folder is for — two cuts are two folders.
  ['The Lord of the Rings The Fellowship of the Ring (2001) Extended Edition',
    'The Lord of the Rings The Fellowship of the Ring', '2001', 'Extended Edition'],
  ["Aliens (1986) [Director's Cut]", 'Aliens', '1986', "Director's Cut"],
  ['Blade Runner (1982) Final Cut', 'Blade Runner', '1982', 'Final Cut'],
  ['Apocalypse Now (1979) Redux', 'Apocalypse Now', '1979', 'Redux'],
  ['Zodiac (2007) [Remastered]', 'Zodiac', '2007', 'Remastered'],
  ['Dune (2021) IMAX', 'Dune', '2021', 'IMAX'],

  // Titles that contain numbers, which is where a year heuristic goes wrong.
  ['2001 A Space Odyssey (1968)', '2001 A Space Odyssey', '1968', null],
  ['1917 (2019)', '1917', '2019', null],
  ['Blade Runner 2049 (2017)', 'Blade Runner 2049', '2017', null],
  ['300 (2006)', '300', '2006', null],

  // Titles a naive tokenizer damages.
  ["Ocean's Eleven (2001)", "Ocean's Eleven", '2001', null],
  ['WALL·E (2008)', 'WALL·E', '2008', null],
  ['Se7en (1995)', 'Se7en', '1995', null],
  ['Ant-Man and the Wasp (2018)', 'Ant-Man and the Wasp', '2018', null],
  ['Spider-Man - No Way Home (2021)', 'Spider-Man - No Way Home', '2021', null],
  ['Mad Max - Fury Road (2015)', 'Mad Max - Fury Road', '2015', null],

  // Nothing but a title.
  ['Casablanca', 'Casablanca', null, null],
  ['The Godfather', 'The Godfather', null, null],
]

test('movie names: the corpus parses to title, year and edition', () => {
  for (const [name, title, year, edition] of CORPUS) {
    const got = parseMovieFolder(name)
    assert.equal(got.title, title, `${name} -> title`)
    assert.equal(got.year, year, `${name} -> year`)
    assert.equal(got.edition, edition, `${name} -> edition`)
  }
})

// --- the year ------------------------------------------------------------

test('movie names: a parenthesised year wins over a number in the title', () => {
  assert.equal(parseMovieFolder('Blade Runner 2049 (2017)').year, '2017')
  assert.equal(parseMovieFolder('Blade Runner 2049 (2017)').title, 'Blade Runner 2049')
})

test('movie names: a number outside film history is not a year', () => {
  // The only thing that can tell "Blade Runner 2049" from "Inception 2010"
  // without asking a provider.
  assert.equal(parseMovieFolder('Blade Runner 2049').year, null)
  assert.equal(parseMovieFolder('Blade Runner 2049').title, 'Blade Runner 2049')
  assert.equal(isYear('1887'), false, 'film starts in 1888')
  assert.equal(isYear('1888'), true)
  assert.equal(isYear(String(new Date().getFullYear() + 1)), true, 'next year is announced already')
  assert.equal(isYear(String(new Date().getFullYear() + 50)), false)
})

test('movie names: a year that opens the name is part of the title', () => {
  assert.equal(parseMovieFolder('2001 A Space Odyssey').year, null)
  assert.equal(parseMovieFolder('2001 A Space Odyssey').title, '2001 A Space Odyssey')
})

test('movie names: the last year-shaped token is the year', () => {
  assert.equal(parseMovieFolder('Fear Street 1994 (2021)').year, '2021')
  assert.equal(parseMovieFolder('Fear Street 1994 (2021)').title, 'Fear Street 1994')
})

// --- ids -----------------------------------------------------------------

test('movie names: an id already in the name is read, in any of its spellings', () => {
  for (const name of [
    'Inception (2010) {imdb-tt1375666}',
    'Inception (2010) [imdbid-tt1375666]',
    'Inception (2010) (tt1375666)',
  ]) {
    assert.equal(parseMovieFolder(name).imdbId, 'tt1375666', name)
  }
  assert.equal(parseMovieFolder('Inception (2010) {tmdb-27205}').tmdbId, '27205')
})

test('movie names: an id is taken out of the title, not left in it', () => {
  assert.equal(parseMovieFolder('Inception (2010) {imdb-tt1375666}').title, 'Inception')
})

// --- separators and release groups ---------------------------------------

test('movie names: dots become spaces only when they outnumber them', () => {
  assert.equal(parseMovieFolder('The.Matrix.1999').title, 'The Matrix')
  assert.equal(parseMovieFolder('Dr. Strangelove (1964)').title, 'Dr. Strangelove')
})

test('movie names: a hyphenated title is not read as a release group', () => {
  // All three have the shape of "x264-SPARKS" and none of them is one.
  assert.equal(parseMovieFolder('Alien - Covenant').title, 'Alien - Covenant')
  assert.equal(parseMovieFolder('X-MEN').title, 'X-MEN')
  assert.equal(parseMovieFolder('Spider-Man').title, 'Spider-Man')
})

test('movie names: a release group on a name with no year is still stripped', () => {
  assert.equal(parseMovieFolder('The.Matrix.1080p.BluRay.x265-TERMINAL').title, 'The Matrix')
})

// --- a video file --------------------------------------------------------

test('movie names: a video extension is not part of the title', () => {
  assert.equal(parseMovieFolder('Inception (2010).mkv').title, 'Inception')
  assert.equal(parseMovieFolder('Inception (2010).mkv').year, '2010')
  assert.equal(parseMovieFolder('Mission Impossible III.mp4').title, 'Mission Impossible III')
})

// --- comparing -----------------------------------------------------------

const parse = parseMovieFolder

test('movie names: a folder already in the target shape differs in nothing', () => {
  assert.deepEqual(compare(parse('Inception (2010)'), parse('Inception (2010)')),
    { year: false, title: false, edition: false, id: false })
})

test('movie names: a missing year is a difference, and a structural one', () => {
  const diff = compare(parse('Inception'), parse('Inception (2010)'))
  assert.equal(diff.year, true)
  assert.equal(diff.title, false)
  assert.ok(names.structural.includes('year'), 'the year is what a media server matches on')
})

test('movie names: two cuts of one film differ in their edition', () => {
  const diff = compare(parse('Blade Runner (1982)'), parse('Blade Runner (1982) Final Cut'))
  assert.equal(diff.edition, true)
  assert.equal(diff.year, false)
  assert.equal(diff.title, false)
})

test('movie names: adding an id to a folder is a difference of its own', () => {
  const diff = compare(parse('Inception (2010)'), parse('Inception (2010) {imdb-tt1375666}'))
  assert.equal(diff.id, true)
  assert.equal(diff.title, false)
})

test('movie names: every difference the comparer reports has a word for it', () => {
  const diff = compare(parse('a'), parse('b'))
  for (const key of Object.keys(diff)) {
    assert.ok(names.order.includes(key), `${key} is listed in the order`)
    assert.equal(typeof names.labels[key], 'string', `${key} has a label`)
  }
})

test('movie names: release noise counts as structural, unlike a reworded title', () => {
  // "Inception.2010.1080p.BluRay.x264-SPARKS" parses to exactly the same title
  // and year as "Inception (2010)", so the only thing separating them is the
  // core's `name` component — and for a film that is not a matter of taste.
  assert.ok(names.structural.includes('name'))
  assert.ok(!names.structural.includes('title'))
  assert.equal(names.labels.name, 'release noise in the name')
})
