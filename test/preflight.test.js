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
