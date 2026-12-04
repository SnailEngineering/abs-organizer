const test = require('node:test')
const assert = require('node:assert/strict')
const mediaTypes = require('../src/main/media')
const { validate } = require('../src/main/templates')
const { diffVocabulary } = require('../src/main/structure')

// The registry every part of the app reaches a media type through. What is
// pinned here is the interface: the description every type must have, the
// behaviour a `ready` one must have on top of it, and the status pill's
// precedence, which is the one piece of real logic on the home screen.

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

// Everything a type must describe about itself, whether or not it can scan.
const DESCRIPTION = ['label', 'kind', 'service', 'unit', 'icon', 'provider']

// Everything a `ready` type must be able to do. This is the whole surface the
// core is allowed to use — if something here is missing, a scan crashes
// halfway through rather than being refused up front.
const BEHAVIOUR = [
  'detectItem', 'looksLikeItemFolder', 'fieldsFromName', 'identityOf', 'externalIdOf',
  'extraFor', 'classifyAll', 'computeIssues', 'identify', 'search', 'fetchById',
  'refreshById', 'propose', 'mergeOverrides', 'rebuild',
]

test('media types: every entry describes its path roles, innermost last', () => {
  for (const type of mediaTypes.list()) {
    assert.ok(Array.isArray(type.roles) && type.roles.length > 0, `${type.id} names its roles`)
    for (const role of type.roles) {
      assert.equal(typeof role.id, 'string')
      assert.equal(typeof role.label, 'string', `${type.id}.${role.id} has a label for the diff UI`)
    }
    // The last role is the item itself; the ones before it are its containers.
    assert.ok(type.roles.length <= 4, `${type.id} does not nest unreasonably deep`)
  }
})

test('media types: every type says what it moves, and whether it renames files', () => {
  for (const type of mediaTypes.list()) {
    assert.ok(['folder', 'file'].includes(type.capabilities.moves), `${type.id} says what it moves`)
    assert.equal(typeof type.capabilities.renamesFiles, 'boolean', `${type.id} answers either way`)
  }
})

test('media types: only the types that need file renaming declare it', () => {
  // It is enforced in preflight and again in the executor, so declaring it is
  // the whole of the permission.
  assert.equal(mediaTypes.get('movies').capabilities.renamesFiles, true, 'a loose film is a file')
  assert.equal(mediaTypes.get('tv').capabilities.renamesFiles, true, 'an episode *is* a file')
  assert.equal(mediaTypes.get('music').capabilities.renamesFiles, true, 'a track *is* a file')
  assert.equal(mediaTypes.get('audiobooks').capabilities.renamesFiles, false, 'audiobooks does not, ever')
})

test('media types: audiobooks will never declare file renaming', () => {
  // AudioBookshelf re-identifies moved folders by content hash. Renaming files
  // inside a book folder breaks that, which is why this one is not a default
  // waiting to be flipped.
  const audiobooks = mediaTypes.get('audiobooks')
  assert.equal(audiobooks.capabilities.moves, 'folder')
  assert.equal(audiobooks.capabilities.renamesFiles, false)
})

test('media types: a ready type implements the whole interface', () => {
  const ready = mediaTypes.list().filter(t => t.status === 'ready')
  assert.ok(ready.length > 0, 'at least one type can actually scan')

  for (const type of ready) {
    for (const field of DESCRIPTION) {
      assert.equal(typeof type[field], 'string', `${type.id}.${field}`)
    }
    for (const method of BEHAVIOUR) {
      assert.equal(typeof type[method], 'function', `${type.id}.${method} is implemented`)
    }
    // The diff needs a name parser for the last role.
    assert.equal(typeof type.names.parse, 'function', `${type.id}.names.parse`)
    assert.equal(typeof type.names.compare, 'function', `${type.id}.names.compare`)
    assert.ok(Array.isArray(type.names.structural), `${type.id}.names.structural`)
    for (const key of type.names.order) {
      assert.equal(typeof type.names.labels[key], 'string', `${type.id}.names.labels.${key}`)
    }
    // A type may also call one of the core's own components structural —
    // `name` for a movie, where release noise is the whole problem — and those
    // are labelled by the core rather than listed in the type's own order.
    const { order, labels } = diffVocabulary(type)
    for (const key of type.names.structural) {
      assert.ok(order.includes(key), `${type.id}: ${key} is comparable`)
      assert.equal(typeof labels[key], 'string', `${type.id}: ${key} is labelled`)
    }
  }
})

// --- what the review screen reads off a type ------------------------------

test('media types: a ready type says what its review card shows', () => {
  for (const type of mediaTypes.list().filter(t => t.status === 'ready')) {
    const { card } = type
    assert.ok(card, `${type.id} describes its card`)
    assert.equal(typeof card.placeholder, 'string', `${type.id} has something to show without a cover`)
    assert.equal(typeof card.byline, 'string', `${type.id} names the line under the title`)
    if (card.pillDetail) {
      assert.equal(typeof card.pillDetail.field, 'string', `${type.id}.card.pillDetail names a field`)
    }
  }
})

test('media types: a ready type says what its edit drawer asks for', () => {
  for (const type of mediaTypes.list().filter(t => t.status === 'ready')) {
    assert.ok(type.editFields?.length > 0, `${type.id} has fields to edit`)

    const ids = new Set(type.editFields.map(f => f.id))
    for (const field of type.editFields) {
      assert.equal(typeof field.label, 'string', `${type.id}.${field.id} has a label`)
      if (field.pattern) {
        // The drawer compiles these. One that does not is a crash on the first
        // keystroke and nothing else would catch it.
        assert.doesNotThrow(() => new RegExp(field.pattern, 'i'), `${type.id}.${field.id} compiles`)
        assert.equal(typeof field.patternHelp, 'string', `${type.id}.${field.id} says what a valid one looks like`)
      }
      if (field.requires) {
        assert.ok(ids.has(field.requires), `${type.id}.${field.id} depends on a field that exists`)
      }
    }
    assert.ok(type.editFields.some(f => f.required), `${type.id} has something it cannot do without`)
    if (type.searchWith) {
      assert.ok(ids.has(type.searchWith), `${type.id} narrows a search by a field it actually has`)
    }
  }
})

test('media types: a ready type says what makes two of its items the same one', () => {
  for (const type of mediaTypes.list().filter(t => t.status === 'ready')) {
    assert.ok(type.dupeFields?.length > 0, `${type.id} can identify an item without an id`)
    assert.ok(type.searchFields?.length > 0, `${type.id} says what its search box looks through`)
    for (const field of [...type.dupeFields, ...type.searchFields]) {
      // These are spliced into a json_extract path, so they are held to the
      // shape a field name has.
      assert.match(field, /^[A-Za-z0-9_.]+$/, `${type.id}: ${field} is a field name`)
    }
  }
})

// --- layouts --------------------------------------------------------------

test('media types: no name component shares a name with a path role', () => {
  // The diff keeps both sets of components in one object, so a name part
  // called `season` would silently overwrite the season *folder*'s comparison
  // and the move would be explained twice in the wrong words.
  for (const type of mediaTypes.list().filter(t => t.status === 'ready')) {
    const roleIds = new Set(type.roles.map(r => r.id))
    for (const key of type.names.order) {
      assert.ok(!roleIds.has(key), `${type.id}: "${key}" is both a path role and a name component`)
    }
  }
})

test('media types: a ready type offers layouts, and every one of them renders', () => {
  // A preset that fails to validate would break every proposal in a library
  // the moment someone picked it, and nothing else would catch it.
  for (const type of mediaTypes.list().filter(t => t.status === 'ready')) {
    assert.ok(type.templates?.length > 0, `${type.id} offers at least one layout`)
    assert.ok(type.tokens?.length > 0, `${type.id} says which tokens a pattern may use`)

    for (const token of type.tokens) {
      assert.equal(typeof token.id, 'string')
      assert.equal(typeof token.label, 'string', `${type.id}.tokens.${token.id} has a label`)
    }
    for (const preset of type.templates) {
      assert.equal(typeof preset.id, 'string')
      assert.equal(typeof preset.label, 'string', `${type.id}/${preset.id} has a label`)
      const check = validate(preset.pattern, type.tokens)
      assert.equal(check.ok, true, `${type.id}/${preset.id}: ${check.error}`)
    }
  }
})

test('media types: a ready type lays every path role out somewhere', () => {
  // The diff reads a proposed path as roles — author, series, book. A default
  // layout that never produces a series folder would leave the diff reporting
  // a role no proposal can ever fill.
  for (const type of mediaTypes.list().filter(t => t.status === 'ready')) {
    const pattern = mediaTypes.patternFor(type, null)
    assert.equal(pattern.split('/').length, type.roles.length,
      `${type.id}: the default layout has a folder per role`)
  }
})

test('media types: a library with no layout of its own gets the type\'s first preset', () => {
  const type = mediaTypes.get('audiobooks')
  assert.equal(mediaTypes.patternFor(type, null), type.templates[0].pattern)
  assert.equal(mediaTypes.presetFor(type, null), type.templates[0].id)
})

test('media types: a stored preset id resolves to its pattern', () => {
  const type = mediaTypes.get('audiobooks')
  const flat = type.templates.find(t => t.id === 'flat')
  assert.equal(mediaTypes.patternFor(type, 'flat'), flat.pattern)
  assert.equal(mediaTypes.presetFor(type, 'flat'), 'flat')
})

test('media types: anything that is not a preset id is the pattern itself', () => {
  const type = mediaTypes.get('audiobooks')
  const own = '{author}/{title}'
  assert.equal(mediaTypes.patternFor(type, own), own)
  assert.equal(mediaTypes.presetFor(type, own), null, 'no preset is highlighted for a custom pattern')
})

test('media types: a type with no layouts resolves to nothing rather than guessing', () => {
  // Every type in the registry offers layouts now. This is the guard for the
  // next one, before its phase lands.
  assert.equal(mediaTypes.patternFor({ id: 'vhs', templates: [] }, null), null)
  assert.equal(mediaTypes.patternFor(null, null), null)
})

test('media types: a type the registry has never heard of is refused by name', () => {
  // A library row written by a newer build, or a hand-edited database. It is
  // refused here rather than crashing halfway through a scan.
  assert.throws(() => mediaTypes.ready('vhs'), /unknown media type/)
  assert.equal(mediaTypes.isReady('vhs'), false, 'an unknown type is never ready')
  assert.equal(mediaTypes.get('vhs'), null)
})

test('media types: every type in the registry ships', () => {
  // Music was the last one. `ready()` still refuses a type whose phase has not
  // landed — that is the guard the next media type is added behind — but there
  // is no longer one in the registry to point it at.
  for (const type of mediaTypes.list()) {
    assert.equal(mediaTypes.isReady(type.id), true, `${type.id} can scan`)
    assert.equal(mediaTypes.ready(type.id).id, type.id)
  }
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
  // Even with a perfectly good scan behind it, a library of a type with no
  // phase behind it has nothing to offer — saying "clean" would be a lie about
  // work that never ran. Every type in the registry ships today, so this is
  // pinned against the shape rather than against a particular one.
  const s = mediaTypes.libraryState({
    type: { id: 'vhs', label: 'VHS', status: 'coming-soon' },
    library: { options: {} },
    scan: { status: 'done' },
    issues: 0,
  })
  assert.equal(s.id, 'coming_soon')
  assert.equal(mediaTypes.libraryState({ type: null }).id, 'coming_soon', 'so does a type we do not know')
})

test('library state: a missing key outranks anything about the library itself', () => {
  const s = mediaTypes.libraryState({
    type: mediaTypes.get('movies'),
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
  // Moving files is off until asked for, which is a default worth stating.
  assert.deepEqual(mediaTypes.defaultOptions(mediaTypes.get('movies')), { foldFlatFiles: false })
  assert.deepEqual(mediaTypes.defaultOptions(null), {})
})

test('media types: the Audible region list is the type\'s, not the renderer\'s', () => {
  const region = mediaTypes.get('audiobooks').settings.find(f => f.id === 'region')
  assert.equal(region.type, 'select')
  assert.ok(region.options.length > 5)
  assert.ok(region.options.every(o => o.value && o.label))
  assert.ok(region.options.some(o => o.value === 'us'))
})

test('media types: every ready type says what its search box looks through', () => {
  for (const type of mediaTypes.list().filter(t => t.status === 'ready')) {
    assert.equal(typeof type.searchHint, 'string', type.id)
  }
})
