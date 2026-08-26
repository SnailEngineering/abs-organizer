const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { migrateLegacyUserData, MARKER } = require('../src/main/user-data-migration')

// Each case builds its own Application Support stand-in: a parent directory
// holding the old app's folder alongside the new one. Nothing here goes near
// the real userData directory.
function support() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-userdata-'))
  return {
    parent,
    newDir: path.join(parent, 'snail-wrangler'),
    legacy(name = 'abs-organizer', files = {}) {
      const dir = path.join(parent, name)
      fs.mkdirSync(dir, { recursive: true })
      for (const [file, contents] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), contents)
      return dir
    },
  }
}

const LEGACY_FILES = {
  'settings.json': '{"libraryPath":"/Volumes/CoyoteLake/Audiobooks","region":"us"}',
  'session.json': '{"version":2,"books":[]}',
  'metadata-cache.json': '{"version":1,"byAsin":{},"bySearch":{}}',
}

test('userdata: the old install\'s files are copied into the renamed directory', () => {
  const s = support()
  const old = s.legacy('abs-organizer', LEGACY_FILES)

  const result = migrateLegacyUserData(s.newDir)

  assert.equal(result.source, old)
  assert.deepEqual(result.copied.sort(), ['metadata-cache.json', 'session.json', 'settings.json'])
  for (const [file, contents] of Object.entries(LEGACY_FILES)) {
    assert.equal(fs.readFileSync(path.join(s.newDir, file), 'utf8'), contents, `${file} came across intact`)
  }
})

test('userdata: the old directory is left exactly as it was', () => {
  const s = support()
  const old = s.legacy('abs-organizer', LEGACY_FILES)

  migrateLegacyUserData(s.newDir)

  assert.deepEqual(fs.readdirSync(old).sort(), Object.keys(LEGACY_FILES).sort(), 'nothing moved or deleted')
})

test('userdata: nothing already in the new directory is overwritten', () => {
  const s = support()
  s.legacy('abs-organizer', LEGACY_FILES)
  fs.mkdirSync(s.newDir, { recursive: true })
  fs.writeFileSync(path.join(s.newDir, 'settings.json'), '{"libraryPath":"/mnt/new"}')

  const result = migrateLegacyUserData(s.newDir)

  assert.equal(fs.readFileSync(path.join(s.newDir, 'settings.json'), 'utf8'), '{"libraryPath":"/mnt/new"}')
  assert.ok(!result.copied.includes('settings.json'), 'the existing file is not reported as copied')
  assert.ok(result.copied.includes('session.json'), 'the ones with no local version still come across')
})

test('userdata: a second launch does not copy again', () => {
  const s = support()
  s.legacy('abs-organizer', LEGACY_FILES)

  migrateLegacyUserData(s.newDir)
  fs.unlinkSync(path.join(s.newDir, 'settings.json'))
  const second = migrateLegacyUserData(s.newDir)

  assert.equal(second.ran, false)
  assert.equal(second.reason, 'already-migrated')
  assert.ok(!fs.existsSync(path.join(s.newDir, 'settings.json')), 'a deliberately deleted file stays deleted')
})

test('userdata: an existing database means the migration belongs to a past life', () => {
  const s = support()
  s.legacy('abs-organizer', LEGACY_FILES)
  fs.mkdirSync(s.newDir, { recursive: true })
  fs.writeFileSync(path.join(s.newDir, 'snail-wrangler.db'), '')

  const result = migrateLegacyUserData(s.newDir)

  assert.equal(result.ran, false)
  assert.ok(!fs.existsSync(path.join(s.newDir, 'settings.json')))
})

test('userdata: with both old names present, the more recently used one wins', () => {
  const s = support()
  s.legacy('abs-organizer', { 'session.json': 'dev' })
  const packaged = s.legacy('ABS Organizer', { 'session.json': 'packaged' })
  const older = new Date(Date.now() - 60_000)
  fs.utimesSync(path.join(s.parent, 'abs-organizer', 'session.json'), older, older)

  const result = migrateLegacyUserData(s.newDir)

  assert.equal(result.source, packaged)
  assert.equal(fs.readFileSync(path.join(s.newDir, 'session.json'), 'utf8'), 'packaged')
})

test('userdata: a fresh install finds nothing and never looks again', () => {
  const s = support()

  const result = migrateLegacyUserData(s.newDir)

  assert.equal(result.source, null)
  assert.deepEqual(result.copied, [])
  assert.equal(result.marked, true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.newDir, MARKER), 'utf8')).source, null)
})

test('userdata: a failed copy withholds the marker so the next launch retries', () => {
  const s = support()
  const old = s.legacy('abs-organizer', LEGACY_FILES)
  // A directory where a file is expected: the copy fails with EISDIR, which is
  // neither "the old install never wrote this one" nor "we already have ours".
  fs.unlinkSync(path.join(old, 'session.json'))
  fs.mkdirSync(path.join(old, 'session.json'))

  const result = migrateLegacyUserData(s.newDir)

  assert.equal(result.marked, false)
  assert.equal(result.failed[0].name, 'session.json')
  assert.deepEqual(result.copied.sort(), ['metadata-cache.json', 'settings.json'], 'the others still came across')
  assert.ok(!fs.existsSync(path.join(s.newDir, MARKER)), 'no marker means it runs again')

  fs.rmdirSync(path.join(old, 'session.json'))
  fs.writeFileSync(path.join(old, 'session.json'), LEGACY_FILES['session.json'])
  const retry = migrateLegacyUserData(s.newDir)
  assert.equal(retry.marked, true)
  assert.deepEqual(retry.copied, ['session.json'], 'the retry copies only what is still missing')
})
