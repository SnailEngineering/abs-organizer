const test = require('node:test')
const assert = require('node:assert/strict')
const mediaTypes = require('../src/main/media/types')

// The presentational half of the media-type registry. What is pinned here is
// the shape every entry has to keep — Phase 4 grows the behavioural half around
// these same ids — and the status pill's precedence, which is the one piece of
// real logic on the home screen.

test('media types: every entry carries what a card needs to render', () => {
  const seen = new Set()
  for (const type of mediaTypes.list()) {
    assert.ok(type.id && !seen.has(type.id), `${type.id} is present exactly once`)
    seen.add(type.id)
    for (const field of ['label', 'kind', 'service', 'unit', 'icon', 'provider']) {
      assert.equal(typeof type[field], 'string', `${type.id}.${field} is a string`)
      assert.ok(type[field].length > 0, `${type.id}.${field} is not empty`)
    }
    assert.ok(['ready', 'beta', 'coming-soon'].includes(type.status), `${type.id}.status is known`)
    assert.equal(typeof type.metric.id, 'string')
    assert.equal(typeof type.metric.label, 'string')
    assert.ok(Array.isArray(type.settings), `${type.id}.settings is a list of fields`)
    for (const field of type.settings) {
      assert.equal(typeof field.id, 'string')
      assert.equal(typeof field.label, 'string')
    }
  }
  assert.deepEqual([...seen], ['audiobooks', 'movies', 'tv', 'music'])
})

test('media types: audiobooks is the one that ships, the rest are coming soon', () => {
  assert.equal(mediaTypes.isReady('audiobooks'), true)
  for (const id of ['movies', 'tv', 'music']) {
    assert.equal(mediaTypes.isReady(id), false, `${id} is not scannable yet`)
  }
  assert.equal(mediaTypes.isReady('vhs'), false, 'an unknown type is never ready')
  assert.equal(mediaTypes.get('vhs'), null)
})

test('media types: a missing provider key is what "not configured" means', () => {
  const movies = mediaTypes.get('movies')
  assert.deepEqual(mediaTypes.missingCredentials(movies, { options: {} }).map(c => c.id), ['tmdbApiKey'])
  assert.deepEqual(mediaTypes.missingCredentials(movies, { options: { tmdbApiKey: '   ' } }).map(c => c.id),
    ['tmdbApiKey'], 'whitespace is not a key')
  assert.deepEqual(mediaTypes.missingCredentials(movies, { options: { tmdbApiKey: 'abc' } }), [])
  assert.deepEqual(mediaTypes.missingCredentials(mediaTypes.get('audiobooks'), { options: {} }), [],
    'a type that needs no credentials is never unconfigured')
})

const audiobooks = () => mediaTypes.get('audiobooks')
const state = over => mediaTypes.libraryState({ type: audiobooks(), library: { options: {} }, ...over })

test('library state: a type the app cannot organise outranks everything else', () => {
  // Even with a perfectly good scan behind it, a Movies library has nothing to
  // offer yet — saying "clean" would be a lie about work that never ran.
  const s = mediaTypes.libraryState({
    type: mediaTypes.get('movies'),
    library: { options: { tmdbApiKey: 'abc' } },
    scan: { status: 'done' },
    issues: 0,
  })
  assert.equal(s.id, 'coming_soon')
  assert.equal(mediaTypes.libraryState({ type: null }).id, 'coming_soon', 'so does a type we do not know')
})

test('library state: a missing key outranks anything about the library itself', () => {
  const s = mediaTypes.libraryState({
    type: { ...mediaTypes.get('movies'), status: 'ready' },
    library: { options: {} },
    scan: { status: 'done' },
    issues: 40,
  })
  assert.equal(s.id, 'not_configured')
  assert.equal(s.tone, 'danger')
})

test('library state: a scan in flight is reported however the row reads', () => {
  assert.equal(state({ scanning: true, scan: { status: 'done' }, issues: 5 }).id, 'scanning')
  assert.equal(state({ scan: { status: 'enriching' } }).id, 'scanning')
  assert.equal(state({ scan: { status: 'scanning' } }).id, 'scanning')
})

test('library state: never scanned is not the same as clean', () => {
  assert.equal(state({ scan: null }).id, 'never_scanned')
  assert.equal(state({ scan: { status: 'done' }, issues: 0 }).id, 'clean')
})

test('library state: issues are counted into the pill', () => {
  const s = state({ scan: { status: 'done' }, issues: 1097 })
  assert.equal(s.id, 'needs_attention')
  assert.match(s.label, /1,097/)
})

test('media types: a type\'s declared defaults are what a new library starts with', () => {
  assert.deepEqual(mediaTypes.defaultOptions(mediaTypes.get('audiobooks')), { region: 'us' })
  // A key has no sensible default — an empty one would read as configured.
  assert.deepEqual(mediaTypes.defaultOptions(mediaTypes.get('movies')), {})
  assert.deepEqual(mediaTypes.defaultOptions(null), {})
})

test('media types: the Audible region list is the type\'s, not the renderer\'s', () => {
  const region = mediaTypes.get('audiobooks').settings.find(f => f.id === 'region')
  assert.equal(region.type, 'select')
  assert.ok(region.options.length > 5)
  assert.ok(region.options.every(o => o.value && o.label))
  assert.ok(region.options.some(o => o.value === 'us'))
})
