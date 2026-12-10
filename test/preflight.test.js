const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { preflight: check } = require('../src/main/preflight')
const { looksLikeItemFolder } = require('../src/main/media/audiobooks/detect')

// Preflight is media-agnostic apart from one question — "is this directory
// itself an item?" — which it asks the media type. These fixtures are
// audiobooks, so it is the audiobook answer that is handed in.
const preflight = (approved, trusted, root) => check(approved, trusted, root, { looksLikeItemFolder })

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'abs-pre-'))
}

function mkdir(p) { fs.mkdirSync(p, { recursive: true }) }

test('preflight: passes a clean move', () => {
  const root = tmpRoot()
  const from = path.join(root, 'Author', 'OldName')
  const to = path.join(root, 'Author', 'New Name [B0XX]')
  mkdir(from)
  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, true)
})

test('preflight: rejects items not in saved session', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'Old')
  mkdir(from)
  const approved = [{ path: from, proposedPath: path.join(root, 'A', 'New') }]
  const session = { items: [] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /not in current session/)
})

test('preflight: rejects when proposed path drifted from session', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'Old')
  mkdir(from)
  const approved = [{ path: from, proposedPath: path.join(root, 'A', 'Renderer-said') }]
  const session = { items: [{ path: from, proposedPath: path.join(root, 'A', 'Server-said') }] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /changed since scan/)
})

test('preflight: rejects destination outside library root', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'Old')
  const to = path.join(root, '..', 'escape')
  mkdir(from)
  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /outside library root/)
})

test('preflight: rejects when source missing on disk', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'GhostFolder')
  const to = path.join(root, 'A', 'Newer')
  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /no longer exists/)
})

test('preflight: rejects when destination already exists', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'Old')
  const to = path.join(root, 'A', 'Existing')
  mkdir(from); mkdir(to)
  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /already exists/)
})

test('preflight: rejects two approved moves with the same destination', () => {
  const root = tmpRoot()
  const fromA = path.join(root, 'A', 'OldA')
  const fromB = path.join(root, 'B', 'OldB')
  const to = path.join(root, 'C', 'Shared')
  mkdir(fromA); mkdir(fromB)
  const approved = [
    { path: fromA, proposedPath: to },
    { path: fromB, proposedPath: to },
  ]
  const session = { items: [
    { path: fromA, proposedPath: to },
    { path: fromB, proposedPath: to },
  ] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.equal(out[1].ok, false)
  assert.match(out[0].reason, /same destination/)
})

// --- Destination-path integrity ------------------------------------------

const fsx = require('node:fs')
const osx = require('node:os')
const pathx = require('node:path')

function tmpLib() {
  return fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'abs-pre-'))
}
function mkBook(root, rel, files = ['a.m4b']) {
  const dir = pathx.join(root, rel)
  fsx.mkdirSync(dir, { recursive: true })
  for (const f of files) fsx.writeFileSync(pathx.join(dir, f), '')
  return dir
}

test('preflight: refuses to nest a book inside an existing book folder', () => {
  // `Cradle` exists as a book folder while another book wants
  // `Cradle/01 - Unsouled`. mkdir -p would silently reuse it and bury one
  // book inside the other.
  const root = tmpLib()
  mkBook(root, pathx.join('Will Wight', 'Cradle'))
  const from = mkBook(root, 'Unsouled')
  const to = pathx.join(root, 'Will Wight', 'Cradle', '01 - Unsouled')

  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const [result] = preflight(approved, session, root)

  assert.equal(result.ok, false)
  assert.match(result.reason, /nest this item inside another item/)
})

test('preflight: refuses when a folder on the destination path is itself moving', () => {
  const root = tmpLib()
  const cradle = mkBook(root, pathx.join('Will Wight', 'Cradle'))
  const from = mkBook(root, 'Unsouled')
  const to = pathx.join(root, 'Will Wight', 'Cradle', '01 - Unsouled')

  const approved = [
    { path: from, proposedPath: to },
    { path: cradle, proposedPath: pathx.join(root, 'Will Wight', 'Cradle Book [B00XXXXXXX]') },
  ]
  const session = { items: approved.map(a => ({ path: a.path, proposedPath: a.proposedPath })) }
  const [result] = preflight(approved, session, root)

  assert.equal(result.ok, false)
  assert.match(result.reason, /itself being moved/)
})

test('preflight: allows a destination whose ancestors are plain series folders', () => {
  const root = tmpLib()
  fsx.mkdirSync(pathx.join(root, 'Will Wight', 'Cradle'), { recursive: true })
  const from = mkBook(root, 'Unsouled')
  const to = pathx.join(root, 'Will Wight', 'Cradle', '01 - Unsouled')

  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  assert.deepEqual(preflight(approved, session, root)[0], { ok: true })
})

test('preflight: refuses to move a folder inside itself', () => {
  const root = tmpLib()
  const from = mkBook(root, 'Some Book')
  const to = pathx.join(from, 'nested')

  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const [result] = preflight(approved, session, root)

  assert.equal(result.ok, false)
  assert.match(result.reason, /inside the source folder/)
})

test('preflight: refuses when a file blocks the destination path', () => {
  const root = tmpLib()
  fsx.mkdirSync(pathx.join(root, 'Author'), { recursive: true })
  fsx.writeFileSync(pathx.join(root, 'Author', 'Series'), 'not a directory')
  const from = mkBook(root, 'Book')
  const to = pathx.join(root, 'Author', 'Series', '01 - Book')

  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const [result] = preflight(approved, session, root)

  assert.equal(result.ok, false)
  assert.match(result.reason, /file blocks the destination path/)
})

// --- file moves -----------------------------------------------------------

const movies = require('../src/main/media/movies')
const audiobooks = require('../src/main/media/audiobooks')

// The same harness, for a type that renames files.
const preflightFor = (type, approved, trusted, root) =>
  check(approved, trusted, root, {
    looksLikeItemFolder: type.looksLikeItemFolder,
    capabilities: type.capabilities,
  })

const ALLOWED = { moves: 'folder', renamesFiles: true }
const filePreflight = (approved, trusted, root, capabilities = ALLOWED) =>
  check(approved, trusted, root, { looksLikeItemFolder, capabilities })

function file(p, body = 'x') {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
  return p
}

// One file item, both as the caller sends it and as the scan remembers it.
function fileMove(root, fromRel, toRel, sidecars = []) {
  const from = path.join(root, fromRel)
  const to = path.join(root, toRel)
  const item = { kind: 'file', path: from, proposedPath: to, sidecars }
  return { from, to, approved: [item], trusted: { items: [item] } }
}

test('preflight: a file move passes when the whole set is clear', () => {
  const root = tmpRoot()
  file(path.join(root, 'Inception.2010.mkv'))
  file(path.join(root, 'Inception.2010.srt'))

  const { approved, trusted } = fileMove(
    root, 'Inception.2010.mkv', 'Inception (2010)/Inception (2010).mkv', ['Inception.2010.srt']
  )
  assert.equal(filePreflight(approved, trusted, root)[0].ok, true)
})

test('preflight: a type that does not rename files is refused a file move', () => {
  // The first of the two places this is enforced.
  const root = tmpRoot()
  file(path.join(root, 'Inception.2010.mkv'))
  const { approved, trusted } = fileMove(root, 'Inception.2010.mkv', 'Inception (2010).mkv')

  const out = filePreflight(approved, trusted, root, { moves: 'folder', renamesFiles: false })
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /does not rename files/)
})

test('preflight: an audiobook can never produce a file operation', () => {
  // Phase 7's "provably impossible". AudioBookshelf re-identifies moved
  // folders by content hash; renaming what is inside one breaks that, so this
  // is not a default waiting to be flipped.
  const root = tmpRoot()
  file(path.join(root, 'Author', 'Book', '01.m4b'))
  const { approved, trusted } = fileMove(root, 'Author/Book/01.m4b', 'Author/Book/001.m4b')

  assert.equal(audiobooks.capabilities.renamesFiles, false)
  const out = preflightFor(audiobooks, approved, trusted, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /does not rename files/)
})

test('preflight: a movie library is allowed one, since it declares it', () => {
  const root = tmpRoot()
  file(path.join(root, 'Inception.2010.mkv'))
  const { approved, trusted } = fileMove(root, 'Inception.2010.mkv', 'Inception (2010).mkv')

  assert.equal(movies.capabilities.renamesFiles, true)
  assert.equal(preflightFor(movies, approved, trusted, root)[0].ok, true)
})

test('preflight: a file item whose source is a directory is refused', () => {
  const root = tmpRoot()
  mkdir(path.join(root, 'Inception.2010.mkv'))
  const { approved, trusted } = fileMove(root, 'Inception.2010.mkv', 'Inception (2010).mkv')

  const out = filePreflight(approved, trusted, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /not a file/)
})

test('preflight: the extension may not change', () => {
  // Renaming .mkv to .mp4 transcodes nothing; it produces a file nothing can
  // open by its name.
  const root = tmpRoot()
  file(path.join(root, 'Inception.2010.mkv'))
  const { approved, trusted } = fileMove(root, 'Inception.2010.mkv', 'Inception (2010).mp4')

  const out = filePreflight(approved, trusted, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /extension/)
})

test('preflight: a companion whose destination is taken stops the whole set', () => {
  // It would fail halfway through the executor and be rolled back; catching it
  // here is a better way to find out.
  const root = tmpRoot()
  file(path.join(root, 'Inception.2010.mkv'))
  file(path.join(root, 'Inception.2010.srt'))
  file(path.join(root, 'Inception (2010)', 'Inception (2010).srt'))

  const { approved, trusted } = fileMove(
    root, 'Inception.2010.mkv', 'Inception (2010)/Inception (2010).mkv', ['Inception.2010.srt']
  )
  const out = filePreflight(approved, trusted, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /Inception \(2010\)\.srt/)
})

test('preflight: a companion that has gone missing stops the set', () => {
  const root = tmpRoot()
  file(path.join(root, 'Inception.2010.mkv'))
  const { approved, trusted } = fileMove(
    root, 'Inception.2010.mkv', 'Inception (2010).mkv', ['Inception.2010.srt']
  )
  const out = filePreflight(approved, trusted, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /no longer there/)
})

test('preflight: a file may be filed into a folder that already holds films', () => {
  // For a folder this would be nesting a book inside a book. For a file it is
  // the point: the loose film is joining the folder that is its item.
  const root = tmpRoot()
  file(path.join(root, 'Inception.2010.en.srt'))
  file(path.join(root, 'Inception (2010)', 'Inception (2010).mkv'))

  const { approved, trusted } = fileMove(
    root, 'Inception.2010.en.srt', 'Inception (2010)/Inception (2010).en.srt'
  )
  assert.equal(filePreflight(approved, trusted, root)[0].ok, true)
})

// --- a rename that only changes case -------------------------------------

test('preflight: fixing the capitalisation of a folder is not a collision', () => {
  // On a case-insensitive volume both names exist and are one directory, so
  // this used to be rejected as a collision with itself — and fixing
  // capitalisation is exactly the kind of tidying this tool is for.
  const root = tmpRoot()
  const from = path.join(root, 'Author', 'brandon sanderson')
  const to = path.join(root, 'Author', 'Brandon Sanderson')
  mkdir(from)

  const approved = [{ path: from, proposedPath: to }]
  const session = { items: [{ path: from, proposedPath: to }] }
  const out = preflight(approved, session, root)

  // Only meaningful where the filesystem is case-insensitive; elsewhere `to`
  // simply does not exist and the move was always fine.
  assert.equal(out[0].ok, true, out[0].reason)
})

test('preflight: fixing the capitalisation of a file is not a collision either', () => {
  const root = tmpRoot()
  file(path.join(root, 'inception (2010).mkv'))
  const { approved, trusted } = fileMove(root, 'inception (2010).mkv', 'Inception (2010).mkv')
  const out = filePreflight(approved, trusted, root)
  assert.equal(out[0].ok, true, out[0].reason)
})

// --- what sameEntry will not vouch for --------------------------------------

const { sameEntry } = require('../src/main/preflight')

test('sameEntry: two hard links share an inode and are still two names', () => {
  // Moving one link onto the other would destroy a name; rename(2) does it
  // without a word, so this must read as a collision.
  const root = tmpRoot()
  const a = path.join(root, 'Inception (2010).mkv')
  const b = path.join(root, 'Inception.2010.mkv')
  file(a)
  fs.linkSync(a, b)
  assert.equal(fs.statSync(a).ino, fs.statSync(b).ino)
  assert.equal(sameEntry(a, b), false)
})

test('sameEntry: a case-only difference on one entry is the same entry', () => {
  const root = tmpRoot()
  const a = path.join(root, 'brandon sanderson')
  mkdir(a)
  const b = path.join(root, 'Brandon Sanderson')
  // Where the volume is case-sensitive, b does not exist, and that is no.
  assert.equal(sameEntry(a, b), fs.existsSync(b))
})

// --- name length ------------------------------------------------------------

test('preflight: a folder name past 255 bytes is refused before anything moves', () => {
  const root = tmpRoot()
  const from = path.join(root, 'Author', 'Book')
  mkdir(from)
  const to = path.join(root, 'Author', 'A'.repeat(256))
  const out = preflight([{ path: from, proposedPath: to }], { items: [{ path: from, proposedPath: to }] }, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /too long.*256 bytes/)
})

test('preflight: name length is counted in bytes, not characters', () => {
  const root = tmpRoot()
  const from = path.join(root, 'Author', 'Book')
  mkdir(from)
  // 90 characters, 270 bytes.
  const to = path.join(root, 'Author', '本'.repeat(90))
  const out = preflight([{ path: from, proposedPath: to }], { items: [{ path: from, proposedPath: to }] }, root)
  assert.match(out[0].reason, /270 bytes/)

  const fits = path.join(root, 'Author', '本'.repeat(85))
  assert.equal(preflight([{ path: from, proposedPath: fits }], { items: [{ path: from, proposedPath: fits }] }, root)[0].ok, true)
})

test('preflight: a subtitle whose longer name would not fit refuses the whole set', () => {
  const root = tmpRoot()
  file(path.join(root, 'film.mkv'))
  file(path.join(root, 'film.en.forced.srt'))
  const long = 'T'.repeat(245)
  const { approved, trusted } = fileMove(root, 'film.mkv', `${long}/${long}.mkv`, ['film.en.forced.srt'])
  const out = filePreflight(approved, trusted, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /too long/)
})
