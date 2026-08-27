const test = require('node:test')
const assert = require('node:assert/strict')

const {
  parseEpisodeName, seasonFromFolder, isSpecial, isMultiEpisode,
} = require('../src/main/media/tv/episode')

// `name -> [show, season, episodes, title]`. Every convention anyone has used
// is in a library somewhere, and the parser has to read all of them.
const CORPUS = [
  // The target shape, and the shape a media server writes.
  ['The Last of Us - S01E03 - Long, Long Time.mkv', 'The Last of Us', 1, [3], 'Long, Long Time'],
  ['The Bear - S02E07 - Forks.mkv', 'The Bear', 2, [7], 'Forks'],

  // Scene releases.
  ['The.Bear.S01E01.mkv', 'The Bear', 1, [1], ''],
  ['Show.S01E01.1080p.WEB-DL.x264-GROUP.mkv', 'Show', 1, [1], ''],
  ['Star.Trek.SNW.S02E01.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv', 'Star Trek SNW', 2, [1], ''],
  ['Severance.S01E09.The.We.We.Are.1080p.mkv', 'Severance', 1, [9], 'The We We Are'],

  // The older cross form.
  ['Severance.1x01.mkv', 'Severance', 1, [1], ''],
  ['Show 2x10 Title.mkv', 'Show', 2, [10], 'Title'],

  // Loose digits, and no show in the name at all — that comes from the path.
  ['S01E03.mkv', '', 1, [3], ''],
  ['s1e2.mkv', '', 1, [2], ''],
  ['Show S1E2.mkv', 'Show', 1, [2], ''],

  // Three-digit seasons and episodes exist, and so do four.
  ['Show S01E100 - Title.mkv', 'Show', 1, [100], 'Title'],

  // Specials.
  ['Show S00E01 - Christmas Special.mkv', 'Show', 0, [1], 'Christmas Special'],
]

test('episode names: the corpus parses to show, season, episode and title', () => {
  for (const [name, show, season, episodes, title] of CORPUS) {
    const got = parseEpisodeName(name)
    assert.equal(got.show, show, `${name} -> show`)
    assert.equal(got.season, season, `${name} -> season`)
    assert.deepEqual(got.episodes, episodes, `${name} -> episodes`)
    assert.equal(got.title, title, `${name} -> title`)
  }
})

// --- more than one episode in a file --------------------------------------

test('episode names: two episodes in one file are both read', () => {
  for (const name of [
    'Show - S01E01E02 - Two Parter.mkv',
    'Show.S01E01-E02.mkv',
    'Show.S01E01-02.mkv',
    'Show 1x01x02.mkv',
  ]) {
    assert.deepEqual(parseEpisodeName(name).episodes, [1, 2], name)
  }
})

test('episode names: three in one file are all read', () => {
  assert.deepEqual(parseEpisodeName('Show.S01E01E02E03.mkv').episodes, [1, 2, 3])
})

test('episode names: a single episode is not a multi-episode file', () => {
  assert.equal(isMultiEpisode(parseEpisodeName('Show.S01E01.mkv').episodes), false)
  assert.equal(isMultiEpisode(parseEpisodeName('Show.S01E01E02.mkv').episodes), true)
})

// --- specials -------------------------------------------------------------

test('episode names: season zero is where specials live', () => {
  assert.equal(isSpecial(parseEpisodeName('Show S00E01.mkv').season), true)
  assert.equal(isSpecial(parseEpisodeName('Show S01E01.mkv').season), false)
  assert.equal(isSpecial(null), false, 'no season at all is not a special')
})

// --- anime and daily shows ------------------------------------------------

test('episode names: an anime numbered straight through has no season', () => {
  const got = parseEpisodeName('Show - 001 - Anime Title.mkv')
  assert.equal(got.season, null)
  assert.equal(got.absolute, 1)
  assert.equal(got.title, 'Anime Title')
})

test('episode names: a number that is part of the title is not an episode', () => {
  // Far more numbers in a name belong to the title than to the numbering, so
  // absolute numbering is only read where it is written as its own field.
  assert.equal(parseEpisodeName('Blade Runner 2049.mkv').absolute, null)
  assert.equal(parseEpisodeName('Show Episode About 1999.mkv').absolute, null)
})

test('episode names: a daily show is numbered by date', () => {
  for (const name of ['Show - 2021-05-03 - Daily.mkv', 'Show.2021.05.03.mkv']) {
    assert.equal(parseEpisodeName(name).date, '2021-05-03', name)
  }
  assert.equal(parseEpisodeName('Show - 2021-05-03 - Daily.mkv').title, 'Daily')
})

test('episode names: a season and episode beat a date in the same name', () => {
  // "Show.2021.05.03.S01E01" is one file, and the numbering is the authority.
  const got = parseEpisodeName('Show.2021.05.03.S01E01.mkv')
  assert.equal(got.season, 1)
  assert.deepEqual(got.episodes, [1])
})

// --- names with nothing to go on ------------------------------------------

test('episode names: a name saying nothing about the episode says so', () => {
  const got = parseEpisodeName('Some Random File.mkv')
  assert.equal(got.season, null)
  assert.deepEqual(got.episodes, [])
  assert.equal(got.absolute, null)
  assert.equal(got.date, null)
})

// --- release noise --------------------------------------------------------

test('episode names: a release group is cut, a hyphenated title is not', () => {
  assert.equal(parseEpisodeName('Show.S01E01.1080p.x264-GROUP.mkv').title, '')
  assert.equal(parseEpisodeName('Show - S01E01 - Spider-Man.mkv').title, 'Spider-Man')
  assert.equal(parseEpisodeName('Show - S01E01 - Spider-Man 1080p.mkv').title, 'Spider-Man')
})

test('episode names: an extension is not part of anything', () => {
  assert.equal(parseEpisodeName('Show - S01E01 - Title.mkv').title, 'Title')
  assert.equal(parseEpisodeName('Show - S01E01 - Title.mp4').title, 'Title')
})

// --- season folders -------------------------------------------------------

test('episode names: a season folder is read in every spelling', () => {
  for (const [folder, season] of [
    ['Season 01', 1], ['Season1', 1], ['season 1', 1], ['S01', 1], ['S1', 1],
    ['Series 2', 2], ['Season 10', 10],
  ]) {
    assert.equal(seasonFromFolder(folder), season, folder)
  }
})

test('episode names: a specials folder is season zero, by any of its names', () => {
  for (const folder of ['Specials', 'Special', 'Season 00', 'Season 0', 'Extras']) {
    assert.equal(seasonFromFolder(folder), 0, folder)
  }
})

test('episode names: a folder that is not a season says so', () => {
  for (const folder of ['The Bear', 'Season', 'Downloads', '']) {
    assert.equal(seasonFromFolder(folder), null, folder)
  }
})

test('episode names: season zero is a real answer, not an absent one', () => {
  // `if (seasonFromFolder(x))` would treat Specials as unknown.
  assert.notEqual(seasonFromFolder('Specials'), null)
  assert.equal(seasonFromFolder('Specials'), 0)
})
