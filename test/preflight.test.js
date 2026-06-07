const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { preflight } = require('../src/main/preflight')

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
  const session = { books: [{ path: from, proposedPath: to }] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, true)
})

test('preflight: rejects items not in saved session', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'Old')
  mkdir(from)
  const approved = [{ path: from, proposedPath: path.join(root, 'A', 'New') }]
  const session = { books: [] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /not in current session/)
})

test('preflight: rejects when proposed path drifted from session', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'Old')
  mkdir(from)
  const approved = [{ path: from, proposedPath: path.join(root, 'A', 'Renderer-said') }]
  const session = { books: [{ path: from, proposedPath: path.join(root, 'A', 'Server-said') }] }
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
  const session = { books: [{ path: from, proposedPath: to }] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.match(out[0].reason, /outside library root/)
})

test('preflight: rejects when source missing on disk', () => {
  const root = tmpRoot()
  const from = path.join(root, 'A', 'GhostFolder')
  const to = path.join(root, 'A', 'Newer')
  const approved = [{ path: from, proposedPath: to }]
  const session = { books: [{ path: from, proposedPath: to }] }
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
  const session = { books: [{ path: from, proposedPath: to }] }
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
  const session = { books: [
    { path: fromA, proposedPath: to },
    { path: fromB, proposedPath: to },
  ] }
  const out = preflight(approved, session, root)
  assert.equal(out[0].ok, false)
  assert.equal(out[1].ok, false)
  assert.match(out[0].reason, /same destination/)
})
