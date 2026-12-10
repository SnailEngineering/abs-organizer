const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const secrets = require('../src/main/secrets')
const session = require('../src/main/session')
const librariesRepo = require('../src/main/db/repo/libraries')
const { open } = require('../src/main/db')

// Stands in for Electron's safeStorage: reversible, and obviously not the
// plain text, so a test can tell a sealed value from an unsealed one.
const fakeKeychain = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: s => Buffer.from([...s].reverse().join(''), 'utf8'),
  decryptString: b => {
    const s = b.toString('utf8')
    if (s.startsWith('!')) throw new Error('wrong keychain')
    return [...s].reverse().join('')
  },
})

const freshDb = () => open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-secrets-')), 'snail-wrangler.db'))

test.afterEach(() => secrets.useBackend(null))

test('secrets: a value is sealed where there is a keychain, and opens again', () => {
  secrets.useBackend(fakeKeychain())
  const sealed = secrets.seal('abc123')
  assert.ok(secrets.isSealed(sealed))
  assert.ok(!sealed.includes('abc123'))
  assert.equal(secrets.unseal(sealed), 'abc123')
  assert.equal(secrets.seal(sealed), sealed, 'sealing twice is sealing once')
})

test('secrets: with no keychain a value is kept as given, not refused', () => {
  secrets.useBackend(fakeKeychain(false))
  assert.equal(secrets.seal('abc123'), 'abc123')
  secrets.useBackend(null)
  assert.equal(secrets.seal('abc123'), 'abc123')
  assert.equal(secrets.unseal('abc123'), 'abc123')
})

test('secrets: a sealed value this machine cannot open reads as no value', () => {
  secrets.useBackend(fakeKeychain())
  const foreign = 'sealed:v1:' + Buffer.from('!nope').toString('base64')
  assert.equal(secrets.unseal(foreign), '')
})

test('session: a TMDB key is sealed in the database and plain to the main process', () => {
  secrets.useBackend(fakeKeychain())
  const db = freshDb()
  const { library } = session.addLibrary(db, { mediaType: 'movies', rootPath: '/films', options: { tmdbApiKey: 'k-123' } })

  assert.ok(secrets.isSealed(librariesRepo.get(db, library.id).options.tmdbApiKey), 'stored sealed')
  assert.equal(session.libraryOr(db, library.id).options.tmdbApiKey, 'k-123', 'opened for the provider')
  db.close()
})

test('session: the renderer is told a key is set, never what it is', () => {
  const db = freshDb()
  const { library } = session.addLibrary(db, { mediaType: 'movies', rootPath: '/films', options: { tmdbApiKey: 'k-123' } })
  const shown = session.forRenderer(library)
  assert.equal(shown.options.tmdbApiKey, undefined)
  assert.deepEqual(shown.credentialsSet, ['tmdbApiKey'])
  assert.equal(shown.options.foldFlatFiles, false, 'everything else is still there')

  const cards = session.libraryCards(db).map(session.forRenderer)
  assert.ok(!JSON.stringify(cards).includes('k-123'))
  db.close()
})

test('session: saving settings without retyping the key keeps it', () => {
  secrets.useBackend(fakeKeychain())
  const db = freshDb()
  const { library } = session.addLibrary(db, { mediaType: 'movies', rootPath: '/films', options: { tmdbApiKey: 'k-123' } })
  session.updateLibrary(db, library.id, { options: { tmdbApiKey: '', foldFlatFiles: true } })
  assert.equal(session.libraryOr(db, library.id).options.tmdbApiKey, 'k-123')
  session.updateLibrary(db, library.id, { options: { tmdbApiKey: 'k-456' } })
  assert.equal(session.libraryOr(db, library.id).options.tmdbApiKey, 'k-456', 'and typing one replaces it')
  db.close()
})

test('session: keys saved before sealing existed are sealed at startup', () => {
  const db = freshDb()
  const { library } = session.addLibrary(db, { mediaType: 'movies', rootPath: '/films', options: { tmdbApiKey: 'k-123' } })
  assert.equal(librariesRepo.get(db, library.id).options.tmdbApiKey, 'k-123', 'no keychain: stored as given')

  secrets.useBackend(fakeKeychain())
  assert.equal(session.sealStoredCredentials(db), 1)
  assert.ok(secrets.isSealed(librariesRepo.get(db, library.id).options.tmdbApiKey))
  assert.equal(session.sealStoredCredentials(db), 0, 'and only once')
  assert.equal(session.libraryOr(db, library.id).options.tmdbApiKey, 'k-123')
  db.close()
})
