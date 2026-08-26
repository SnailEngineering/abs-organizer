const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const tmdb = require('../src/main/media/movies/tmdb')
const { TEMPLATES } = require('../src/main/media/movies/layout')

const ROOT = path.sep === '/' ? '/films' : 'C:\\films'
const join = (...p) => p.join(path.sep)

// TMDB's own shape, as the API returns it.
const RAW = {
  id: 27205,
  imdb_id: 'tt1375666',
  title: 'Inception',
  original_title: 'Inception',
  release_date: '2010-07-15',
  poster_path: '/abc.jpg',
  credits: { crew: [{ job: 'Director', name: 'Christopher Nolan' }, { job: 'Editor', name: 'Lee Smith' }] },
}

const meta = (over = {}) => ({ ...tmdb.normalize(RAW), ...over })

function item(over = {}) {
  return {
    path: join(ROOT, 'somewhere'),
    relativePath: 'somewhere',
    segments: ['somewhere'],
    folderName: 'somewhere',
    year: null, imdbId: null, tmdbId: null, edition: null,
    ...over,
  }
}

// An in-memory stand-in for the provider-scoped cache, so nothing here goes
// near the network.
function fakeCache() {
  const byId = new Map()
  const bySearch = new Map()
  const key = (t, y) => `${t}|${y ?? ''}`
  return {
    getById: id => byId.get(String(id)) ?? null,
    setById: (id, v) => byId.set(String(id), v),
    getBySearch: (t, y) => bySearch.get(key(t, y)) ?? null,
    setBySearch: (t, y, v) => bySearch.set(key(t, y), v),
  }
}

// --- normalize ------------------------------------------------------------

test('tmdb: a record is reduced to what a proposal and a card need', () => {
  assert.deepEqual(tmdb.normalize(RAW), {
    tmdbId: '27205',
    imdbId: 'tt1375666',
    title: 'Inception',
    originalTitle: 'Inception',
    year: '2010',
    releaseDate: '2010-07-15',
    directors: ['Christopher Nolan'],
    coverUrl: `${tmdb.IMAGE_BASE}/abc.jpg`,
    source: 'tmdb',
  })
})

test('tmdb: a record missing its poster, date or credits still normalizes', () => {
  const bare = tmdb.normalize({ id: 5, title: 'Untitled' })
  assert.equal(bare.coverUrl, null)
  assert.equal(bare.year, null)
  assert.deepEqual(bare.directors, [])
  assert.equal(bare.imdbId, null)
})

test('tmdb: the id is a string, so it matches what a folder name carries', () => {
  assert.equal(tmdb.normalize({ id: 27205 }).tmdbId, '27205')
})

// --- scoring --------------------------------------------------------------

const score = (query, candidate) => tmdb.scoreCandidate(query, { originalTitle: null, ...candidate })

test('tmdb: the year is what separates two films of one name', () => {
  const query = { title: 'The Mummy', year: '1999' }
  const right = score(query, { title: 'The Mummy', year: '1999' })
  const remake = score(query, { title: 'The Mummy', year: '2017' })
  assert.ok(right > remake, `${right} beats ${remake}`)
  assert.ok(right >= tmdb.MIN_AUTO_MATCH_SCORE, 'the right one is taken without asking')
  assert.ok(remake < tmdb.MIN_AUTO_MATCH_SCORE, 'the remake is not')
})

test('tmdb: a festival year and a release year are not a disagreement', () => {
  const near = score({ title: 'Whiplash', year: '2014' }, { title: 'Whiplash', year: '2015' })
  const far = score({ title: 'Whiplash', year: '2014' }, { title: 'Whiplash', year: '2019' })
  assert.ok(near >= tmdb.MIN_AUTO_MATCH_SCORE, `one year out is still a match (${near})`)
  assert.ok(near > far)
})

test('tmdb: a folder keeping the short title still matches the full one', () => {
  const s = score({ title: 'Dune', year: '2021' }, { title: 'Dune: Part One', year: '2021' })
  assert.ok(s >= tmdb.MIN_AUTO_MATCH_SCORE, `short titles match their full form (${s})`)
})

test('tmdb: a different film with a similar title is not taken automatically', () => {
  const s = score({ title: 'The Departed', year: '2006' }, { title: 'Deep Impact', year: '1998' })
  assert.ok(s < tmdb.MIN_AUTO_MATCH_SCORE, `${s} is below the bar`)
})

test('tmdb: candidates come back best first', () => {
  const ranked = tmdb.rankCandidates({ title: 'Dune', year: '2021' }, [
    { title: 'Dune', originalTitle: 'Dune', year: '1984' },
    { title: 'Dune: Part One', originalTitle: 'Dune', year: '2021' },
  ])
  assert.equal(ranked[0].year, '2021')
  assert.ok(ranked[0].matchScore > ranked[1].matchScore)
})

// --- fetchMetadata, off the cache ----------------------------------------

test('tmdb: a library with no key is told so, and nothing is attempted', async () => {
  const res = await tmdb.fetchMetadata(item(), fakeCache(), {})
  assert.equal(res.metadata, null)
  assert.match(res.error, /no TMDB API key/)
})

test('tmdb: an id in the folder name is answered from the cache outright', async () => {
  const cache = fakeCache()
  cache.setById('27205', { metadata: meta() })

  const res = await tmdb.fetchMetadata(
    item({ tmdbId: '27205', folderName: 'Inception (2010) {tmdb-27205}' }),
    cache, { tmdbApiKey: 'k' }
  )
  assert.equal(res.metadata.title, 'Inception')
  assert.equal(res.fromCache, true)
  assert.equal(res.matchScore, 1, 'an id round-trip is as certain as this gets')
})

test('tmdb: a cached search hit is served without searching again', async () => {
  const cache = fakeCache()
  cache.setBySearch('Inception', '2010', { metadata: meta(), matchScore: 0.9 })

  const res = await tmdb.fetchMetadata(item({ folderName: 'Inception (2010)' }), cache, { tmdbApiKey: 'k' })
  assert.equal(res.metadata.tmdbId, '27205')
  assert.equal(res.fromCache, true)
  assert.equal(res.matchScore, 0.9)
})

test('tmdb: a cached miss is a miss, not another request', async () => {
  const cache = fakeCache()
  cache.setBySearch('Nonesuch', null, { metadata: null, notFound: true, matchScore: 0.1 })

  const res = await tmdb.fetchMetadata(item({ folderName: 'Nonesuch' }), cache, { tmdbApiKey: 'k' })
  assert.equal(res.metadata, null)
  assert.equal(res.error, null)
  assert.equal(res.fromCache, true)
})

test('tmdb: a folder whose name leaves no title is not searched for nothing', async () => {
  const res = await tmdb.fetchMetadata(item({ folderName: '1080p' }), fakeCache(), { tmdbApiKey: 'k' })
  assert.equal(res.metadata, null)
  assert.equal(res.error, null)
})

test('tmdb: a cancelled scan stops asking', async () => {
  tmdb.cancel()
  const res = await tmdb.fetchMetadata(item({ folderName: 'Inception (2010)' }), fakeCache(), { tmdbApiKey: 'k' })
  tmdb.resetCancel()
  assert.equal(res.metadata, null)
  assert.equal(res.error, null)
})

// --- the proposal ---------------------------------------------------------

const pattern = id => TEMPLATES.find(t => t.id === id).pattern

test('tmdb: a film is proposed as Title (Year), directly under the root', () => {
  const r = tmdb.buildProposal(item(), meta(), ROOT)
  assert.equal(r.proposedPath, join(ROOT, 'Inception (2010)'))
})

test('tmdb: a film with no year gets no empty parentheses', () => {
  const r = tmdb.buildProposal(item(), meta({ year: null }), ROOT)
  assert.equal(path.basename(r.proposedPath), 'Inception')
})

test('tmdb: the edition comes from the folder, since the provider has one record', () => {
  const r = tmdb.buildProposal(item(), meta(), ROOT, { edition: "Director's Cut" })
  assert.equal(path.basename(r.proposedPath), "Inception (2010) {edition-Director's Cut}")
})

test('tmdb: two cuts of one film do not propose the same folder', () => {
  // Without the edition both land on "Inception (2010)" and preflight refuses
  // the pair — the user is told there is a problem and given no way to act.
  const plain = tmdb.buildProposal(item(), meta(), ROOT)
  const cut = tmdb.buildProposal(item(), meta(), ROOT, { edition: 'Extended Edition' })
  assert.notEqual(plain.proposedPath, cut.proposedPath)
})

test('tmdb: the id presets write the id the way their server reads it', () => {
  assert.equal(
    path.basename(tmdb.buildProposal(item(), meta(), ROOT, { pattern: pattern('plex-imdb') }).proposedPath),
    'Inception (2010) {imdb-tt1375666}'
  )
  assert.equal(
    path.basename(tmdb.buildProposal(item(), meta(), ROOT, { pattern: pattern('jellyfin-tmdb') }).proposedPath),
    'Inception (2010) [tmdbid-27205]'
  )
})

test('tmdb: a film with no IMDb id gets no stranded braces', () => {
  const r = tmdb.buildProposal(item(), meta({ imdbId: null }), ROOT, { pattern: pattern('plex-imdb') })
  assert.equal(path.basename(r.proposedPath), 'Inception (2010)')
})

test('tmdb: a movie is proposed one level down, whatever shelf it was on', () => {
  const shelved = item({ relativePath: join('Action', 'Inception.2010.1080p'), path: join(ROOT, 'Action', 'Inception.2010.1080p') })
  const r = tmdb.buildProposal(shelved, meta(), ROOT)
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 1)
})

test('tmdb: a separator in the title cannot create a folder', () => {
  const r = tmdb.buildProposal(item(), meta({ title: 'Face/Off' }), ROOT)
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 1)
  assert.equal(path.basename(r.proposedPath), 'Face-Off (2010)')
})

test('tmdb: a colon in a title is not a path separator either', () => {
  const r = tmdb.buildProposal(item(), meta({ title: 'Dune: Part Two', year: '2024' }), ROOT)
  assert.equal(path.relative(ROOT, r.proposedPath).split(path.sep).length, 1)
  assert.equal(path.basename(r.proposedPath), 'Dune - Part Two (2024)')
})

// --- confidence -----------------------------------------------------------

test('tmdb: an id that round-trips is certain; a search is only as good as its score', () => {
  const byId = tmdb.buildProposal(item({ tmdbId: '27205' }), meta(), ROOT)
  assert.equal(byId.confidence, 1)

  const byImdb = tmdb.buildProposal(item({ imdbId: 'tt1375666' }), meta(), ROOT)
  assert.equal(byImdb.confidence, 1)

  const searched = tmdb.buildProposal(item(), meta(), ROOT, { matchScore: 0.8 })
  assert.equal(searched.confidence, 0.8)
})

test('tmdb: a matching year is worth more than nothing to go on', () => {
  const withYear = tmdb.buildProposal(item({ year: '2010' }), meta(), ROOT)
  const without = tmdb.buildProposal(item(), meta(), ROOT)
  assert.ok(withYear.confidence > without.confidence)
})

test('tmdb: a film already where it belongs is not a change', () => {
  const here = item({ path: join(ROOT, 'Inception (2010)') })
  assert.equal(tmdb.buildProposal(here, meta(), ROOT).changed, false)
})
