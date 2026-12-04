const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { open } = require('../src/main/db')
const settings = require('../src/main/db/repo/settings')
const libraries = require('../src/main/db/repo/libraries')
const scans = require('../src/main/db/repo/scans')
const repo = require('../src/main/db/repo/items')
const { FILTERS } = require('../src/main/media/audiobooks/filters')

// The repo takes the media type's filters rather than importing a list of its
// own; these fixtures are audiobooks.
const items = {
  ...repo,
  counts: (db, scanId) => repo.counts(db, scanId, FILTERS),
  page: (db, scanId, options = {}) => repo.page(db, scanId, { ...options, filters: FILTERS }),
  actionCounts: (db, scanId, options = {}) => repo.actionCounts(db, scanId, { ...options, filters: FILTERS }),
  approveMatching: (db, scanId, options = {}) => repo.approveMatching(db, scanId, { ...options, filters: FILTERS }),
}
const moves = require('../src/main/db/repo/moves')

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-repo-'))
  return open(path.join(dir, 'snail-wrangler.db'))
}

function seed(db, { rootPath = '/Volumes/NAS/Audiobooks' } = {}) {
  const library = libraries.ensure(db, { mediaType: 'audiobooks', name: 'Audiobooks', rootPath })
  const scanId = scans.start(db, library.id, { status: 'enriching' })
  return { library, scanId }
}

// --- settings ------------------------------------------------------------

test('settings: values round-trip as JSON, not as strings', () => {
  const db = fresh()
  settings.set(db, 'theme', 'dark')
  settings.set(db, 'concurrency', 4)
  settings.set(db, 'flags', { beta: true })

  assert.equal(settings.get(db, 'theme'), 'dark')
  assert.equal(settings.get(db, 'concurrency'), 4)
  assert.deepEqual(settings.get(db, 'flags'), { beta: true })
  assert.equal(settings.get(db, 'missing', 'fallback'), 'fallback')
  assert.equal(settings.has(db, 'theme'), true)
  assert.equal(settings.has(db, 'missing'), false)
  db.close()
})

test('settings: setting an existing key replaces it', () => {
  const db = fresh()
  settings.set(db, 'theme', 'dark')
  settings.set(db, 'theme', 'light')
  assert.equal(settings.get(db, 'theme'), 'light')
  assert.deepEqual(Object.keys(settings.all(db)), ['theme'])
  db.close()
})

// --- libraries -----------------------------------------------------------

test('libraries: ensure creates once and finds thereafter', () => {
  const db = fresh()
  const first = libraries.ensure(db, { mediaType: 'audiobooks', name: 'Audiobooks', rootPath: '/lib' })
  const second = libraries.ensure(db, { mediaType: 'audiobooks', name: 'Renamed', rootPath: '/lib' })

  assert.equal(second.id, first.id)
  assert.equal(second.name, 'Audiobooks', 'ensure does not rename an existing library')
  assert.equal(libraries.list(db).length, 1)
  db.close()
})

test('libraries: the same root can hold two libraries of different media types', () => {
  const db = fresh()
  libraries.ensure(db, { mediaType: 'audiobooks', name: 'Books', rootPath: '/media' })
  libraries.ensure(db, { mediaType: 'music', name: 'Music', rootPath: '/media' })
  assert.equal(libraries.list(db).length, 2)
  db.close()
})

test('libraries: options are stored as JSON and patched independently', () => {
  const db = fresh()
  const lib = libraries.ensure(db, {
    mediaType: 'audiobooks', name: 'Audiobooks', rootPath: '/lib', options: { region: 'us' },
  })
  const updated = libraries.update(db, lib.id, { name: 'Main', options: { region: 'uk' } })

  assert.equal(updated.name, 'Main')
  assert.deepEqual(updated.options, { region: 'uk' })
  assert.equal(updated.rootPath, '/lib', 'untouched fields stay put')
  db.close()
})

// --- scans ---------------------------------------------------------------

test('scans: the latest scan for a library is the most recent one', () => {
  const db = fresh()
  const lib = libraries.ensure(db, { mediaType: 'audiobooks', name: 'L', rootPath: '/lib' })
  scans.start(db, lib.id, { startedAt: '2026-01-01T00:00:00.000Z' })
  const newer = scans.start(db, lib.id, { startedAt: '2026-06-01T00:00:00.000Z' })

  assert.equal(scans.latest(db, lib.id).id, newer)
  assert.equal(scans.listForLibrary(db, lib.id).length, 2)
  db.close()
})

test('scans: two libraries keep their scans to themselves', () => {
  const db = fresh()
  const books = libraries.ensure(db, { mediaType: 'audiobooks', name: 'B', rootPath: '/books' })
  const music = libraries.ensure(db, { mediaType: 'music', name: 'M', rootPath: '/music' })
  scans.start(db, books.id)
  const musicScan = scans.start(db, music.id)

  assert.equal(scans.listForLibrary(db, books.id).length, 1)
  assert.equal(scans.latest(db, music.id).id, musicScan)
  db.close()
})

test('scans: stats are updated in place', () => {
  const db = fresh()
  const { library } = seed(db)
  const id = scans.start(db, library.id)
  scans.update(db, id, { analysed: 12, apiCalls: 3, status: 'done', finishedAt: '2026-01-01T00:00:00.000Z' })

  const scan = scans.get(db, id)
  assert.equal(scan.analysed, 12)
  assert.equal(scan.apiCalls, 3)
  assert.equal(scan.status, 'done')
  assert.equal(scan.finishedAt, '2026-01-01T00:00:00.000Z')
  db.close()
})

test('scans: skipped folders are recorded against the scan that skipped them', () => {
  const db = fresh()
  const { scanId } = seed(db)
  scans.addSkipped(db, scanId, [
    { relativePath: 'Author/Empty', reason: 'no audio files' },
    { relativePath: 'Unreadable', reason: 'unreadable' },
  ])
  assert.deepEqual(scans.listSkipped(db, scanId), [
    { relativePath: 'Author/Empty', reason: 'no audio files' },
    { relativePath: 'Unreadable', reason: 'unreadable' },
  ])
  db.close()
})

// --- items ---------------------------------------------------------------

const item = (relPath, extra = {}) => ({
  relPath,
  name: relPath.split('/').pop(),
  depth: relPath.split('/').length - 1,
  classification: 'clean',
  ...extra,
})

test('items: a discovered set is written and read back whole', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, {
    libraryId: library.id,
    scanId,
    items: [
      item('Brandon Sanderson/Warbreaker [B003EZYDBO]', {
        externalId: 'B003EZYDBO',
        extra: { multiDisc: true, discCount: 3 },
        issues: [{ code: 'needs_number', severity: 'warning', label: 'Missing series number' }],
      }),
      item('Will Wight/Cradle/Bloodline'),
    ],
  })

  const all = items.listForScan(db, scanId)
  assert.equal(all.length, 2)
  assert.equal(all[0].relPath, 'Brandon Sanderson/Warbreaker [B003EZYDBO]')
  assert.equal(all[0].externalId, 'B003EZYDBO')
  assert.deepEqual(all[0].extra, { multiDisc: true, discCount: 3 })
  assert.equal(all[0].pending, true, 'a freshly discovered item is awaiting metadata')
  assert.deepEqual(all[0].issues, [{ code: 'needs_number', severity: 'warning', label: 'Missing series number' }])
  assert.deepEqual(all[1].issues, [])
  db.close()
})

test('items: the same folder cannot be recorded twice in one scan', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, { libraryId: library.id, scanId, items: [item('A/B')] })
  assert.throws(
    () => items.insertMany(db, { libraryId: library.id, scanId, items: [item('A/B')] }),
    /UNIQUE/i
  )
  db.close()
})

test('items: an insert that fails part-way leaves no half-written scan', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  assert.throws(() => items.insertMany(db, {
    libraryId: library.id,
    scanId,
    items: [item('A/B'), item('A/C'), item('A/B')],
  }))
  assert.equal(items.countForScan(db, scanId), 0)
  db.close()
})

test('items: enrichment updates in place and replaces the issue list', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, {
    libraryId: library.id,
    scanId,
    items: [item('Books/Warbreaker [B003EZYDBO]', {
      issues: [{ code: 'flat_books', severity: 'error', label: 'No author folder' }],
    })],
  })

  const written = items.enrichMany(db, scanId, [{
    relPath: 'Books/Warbreaker [B003EZYDBO]',
    externalId: 'B003EZYDBO',
    metadata: { asin: 'B003EZYDBO', title: 'Warbreaker', authors: ['Brandon Sanderson'] },
    matchScore: 1,
    confidence: 1,
    proposedRelPath: 'Brandon Sanderson/Warbreaker [B003EZYDBO]',
    diff: { changed: true, structural: true },
    structural: true,
    cosmetic: false,
    pending: false,
    edited: false,
    lookupError: null,
    issues: [{ code: 'flat_books', severity: 'error', label: 'No author folder' }],
  }])

  assert.equal(written, 1)
  const enriched = items.getByRelPath(db, scanId, 'Books/Warbreaker [B003EZYDBO]')
  assert.equal(enriched.pending, false)
  assert.equal(enriched.metadata.title, 'Warbreaker')
  assert.equal(enriched.proposedRelPath, 'Brandon Sanderson/Warbreaker [B003EZYDBO]')
  assert.equal(enriched.structural, true)
  assert.equal(enriched.issues.length, 1, 'issues are replaced, not appended to')
  db.close()
})

test('items: enrichment for one scan does not touch another scan of the same folder', () => {
  const db = fresh()
  const { library } = seed(db)
  const older = scans.start(db, library.id)
  const newer = scans.start(db, library.id)
  items.insertMany(db, { libraryId: library.id, scanId: older, items: [item('A/B')] })
  items.insertMany(db, { libraryId: library.id, scanId: newer, items: [item('A/B')] })

  items.enrichMany(db, newer, [{ relPath: 'A/B', confidence: 1, pending: false, issues: [] }])

  assert.equal(items.getByRelPath(db, newer, 'A/B').pending, false)
  assert.equal(items.getByRelPath(db, older, 'A/B').pending, true)
  db.close()
})

test('items: issues come back in the order they were computed', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, {
    libraryId: library.id,
    scanId,
    items: [item('A/B', {
      issues: [
        { code: 'ep_export', severity: 'error', label: 'Old Audible export (_ep#)' },
        { code: 'anomaly', severity: 'warning', label: "Can't read this folder name" },
        { code: 'missing_asin', severity: 'warning', label: 'Missing Audible ID' },
      ],
    })],
  })
  assert.deepEqual(
    items.getByRelPath(db, scanId, 'A/B').issues.map(i => i.code),
    ['ep_export', 'anomaly', 'missing_asin'],
    'not re-sorted alphabetically by the primary key'
  )
  db.close()
})

test('items: approvals are a set the renderer replaces wholesale', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, { libraryId: library.id, scanId, items: [item('A/B'), item('A/C'), item('A/D')] })

  items.setApproved(db, scanId, ['A/B', 'A/C'])
  assert.deepEqual(items.listApproved(db, scanId), ['A/B', 'A/C'])

  items.setApproved(db, scanId, ['A/D'])
  assert.deepEqual(items.listApproved(db, scanId), ['A/D'], 'the previous selection is cleared')
  db.close()
})

test('items: relocating a moved folder clears its proposal and its problems', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, {
    libraryId: library.id,
    scanId,
    items: [item('Books/Warbreaker [B003EZYDBO]', {
      proposedRelPath: 'Brandon Sanderson/Warbreaker [B003EZYDBO]',
      structural: true,
      approved: true,
      issues: [{ code: 'flat_books', severity: 'error', label: 'No author folder' }],
    })],
  })

  items.relocate(db, scanId, 'Books/Warbreaker [B003EZYDBO]', 'Brandon Sanderson/Warbreaker [B003EZYDBO]', {
    name: 'Warbreaker [B003EZYDBO]',
  })

  assert.equal(items.getByRelPath(db, scanId, 'Books/Warbreaker [B003EZYDBO]'), null)
  const moved = items.getByRelPath(db, scanId, 'Brandon Sanderson/Warbreaker [B003EZYDBO]')
  assert.equal(moved.depth, 1)
  assert.equal(moved.proposedRelPath, null)
  assert.equal(moved.approved, false)
  assert.deepEqual(moved.issues, [])
  db.close()
})

test('items: an undo can put the problems back with the folder', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, { libraryId: library.id, scanId, items: [item('Brandon Sanderson/Warbreaker')] })

  items.relocate(db, scanId, 'Brandon Sanderson/Warbreaker', 'Books/Warbreaker', {
    name: 'Warbreaker',
    issues: [{ code: 'stale', severity: 'info', label: 'Re-scan to re-check' }],
  })

  assert.deepEqual(
    items.getByRelPath(db, scanId, 'Books/Warbreaker').issues,
    [{ code: 'stale', severity: 'info', label: 'Re-scan to re-check' }]
  )
  db.close()
})

// --- moves ---------------------------------------------------------------

test('moves: a planned batch is settled in place', () => {
  const db = fresh()
  const { library } = seed(db)
  moves.plan(db, {
    batchId: 'abc-123',
    libraryId: library.id,
    moves: [
      { fromRel: 'Books/A', toRel: 'Author/A' },
      { fromRel: 'Books/B', toRel: 'Author/B' },
    ],
  })
  assert.deepEqual(moves.listForBatch(db, 'abc-123').map(m => m.status), ['planned', 'planned'])

  moves.settle(db, 'abc-123', [
    { fromRel: 'Books/A', toRel: 'Author/A', status: 'moved' },
    { fromRel: 'Books/B', toRel: 'Author/B', status: 'failed', reason: 'destination already exists' },
  ])

  const settled = moves.listForBatch(db, 'abc-123')
  assert.equal(settled.length, 2, 'settling updates rather than duplicating')
  assert.deepEqual(settled.map(m => m.status), ['moved', 'failed'])
  assert.equal(settled[1].reason, 'destination already exists')
  db.close()
})

test('moves: batches are listed per library with their status counts', () => {
  const db = fresh()
  const { library } = seed(db)
  moves.plan(db, { batchId: 'b1', libraryId: library.id, moves: [{ fromRel: 'A', toRel: 'B' }] })
  moves.settle(db, 'b1', [{ fromRel: 'A', toRel: 'B', status: 'moved' }])

  const [batch] = moves.listBatches(db, library.id)
  assert.equal(batch.batchId, 'b1')
  assert.equal(batch.counts.moved, 1)
  assert.equal(batch.counts.failed, 0)
  db.close()
})

test('moves: an undo settles moves it never planned', () => {
  const db = fresh()
  const { library } = seed(db)
  moves.recordBatch(db, { batchId: 'undo-b1', libraryId: library.id, reverses: 'b1' })
  moves.settle(db, 'undo-b1', [{ fromRel: 'Author/A', toRel: 'Books/A', status: 'undone' }])

  const [batch] = moves.listBatches(db, library.id)
  assert.equal(batch.reverses, 'b1')
  assert.equal(batch.counts.undone, 1)
  db.close()
})

// --- bulk selection, retention and carry-over ----------------------------

const fixable = (relPath, extra = {}) => item(relPath, {
  proposedRelPath: `Fixed/${relPath.split('/').pop()}`,
  diff: { changed: true, structural: true },
  structural: true,
  confidence: 1,
  pending: false,
  ...extra,
})

test('items: bulk approve takes everything offerable under the current filter', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, {
    libraryId: library.id,
    scanId,
    items: [
      fixable('A/One'),
      fixable('A/Two'),
      item('A/Clean', { pending: false }),                                   // nothing to fix
      fixable('A/Unsure', { confidence: 0.6 }),
      fixable('A/Retitle', { structural: false, cosmetic: true, diff: { changed: true, title: true } }),
    ],
  })

  assert.deepEqual(items.actionCounts(db, scanId, { filter: 'all' }), { fixable: 4, safe: 2, unselectedSafe: 2 })

  assert.equal(items.approveMatching(db, scanId, { filter: 'all', mode: 'safe' }), 2)
  assert.deepEqual(items.listApproved(db, scanId), ['A/One', 'A/Two'], 'only the near-certain structural fixes')

  assert.equal(items.approveMatching(db, scanId, { filter: 'all', mode: 'fixable' }), 2, 'the two already approved are not re-counted')
  assert.equal(items.approvedCount(db, scanId), 4)
  assert.deepEqual(items.actionCounts(db, scanId, { filter: 'all' }).unselectedSafe, 0)
  db.close()
})

test('items: a duplicate copy stood down is never swept up by a bulk approve', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, { libraryId: library.id, scanId, items: [fixable('A/Keeper'), fixable('B/Other Copy')] })

  items.approveMatching(db, scanId, { filter: 'all', mode: 'fixable', exclude: ['B/Other Copy'] })

  assert.deepEqual(items.listApproved(db, scanId), ['A/Keeper'])
  db.close()
})

test('items: clearing the selection only clears what the filter shows', () => {
  const db = fresh()
  const { library, scanId } = seed(db)
  items.insertMany(db, {
    libraryId: library.id,
    scanId,
    items: [
      fixable('A/Structural', { issues: [{ code: 'needs_number', severity: 'warning', label: 'n' }] }),
      fixable('A/Cosmetic', { structural: false, cosmetic: true, diff: { changed: true, title: true } }),
    ],
  })
  items.approveMatching(db, scanId, { filter: 'all', mode: 'fixable' })
  assert.equal(items.approvedCount(db, scanId), 2)

  items.approveMatching(db, scanId, { filter: 'needs_number', mode: 'clear' })

  assert.deepEqual(items.listApproved(db, scanId), ['A/Cosmetic'], 'the other filter keeps its selection')
  db.close()
})

test('items: approvals carry across a rescan by relative path', () => {
  const db = fresh()
  const { library } = seed(db)
  const first = scans.start(db, library.id)
  items.insertMany(db, { libraryId: library.id, scanId: first, items: [fixable('A/One'), fixable('A/Two')] })
  items.setApproved(db, first, ['A/One'])

  const second = scans.start(db, library.id)
  items.insertMany(db, { libraryId: library.id, scanId: second, items: [fixable('A/One'), fixable('A/Three')] })
  assert.equal(items.carryApprovals(db, first, second), 1)

  assert.deepEqual(items.listApproved(db, second), ['A/One'])
  assert.deepEqual(items.listApproved(db, first), ['A/One'], 'the old scan is left as it was')
  db.close()
})

test('scans: pruning keeps the newest three and takes the rest of the rows with it', () => {
  const db = fresh()
  const lib = libraries.ensure(db, { mediaType: 'audiobooks', name: 'L', rootPath: '/lib' })
  const ids = []
  for (let i = 1; i <= 5; i++) {
    const id = scans.start(db, lib.id, { startedAt: `2026-0${i}-01T00:00:00.000Z` })
    items.insertMany(db, { libraryId: lib.id, scanId: id, items: [item('A/B')] })
    ids.push(id)
  }

  assert.equal(scans.prune(db, lib.id, 3), 2)

  assert.deepEqual(scans.listForLibrary(db, lib.id).map(s => s.id), [ids[4], ids[3], ids[2]])
  assert.equal(db.prepare('SELECT count(*) AS n FROM item').get().n, 3, 'the dropped scans took their items with them')
  db.close()
})

test('scans: pruning one library leaves another library\'s history alone', () => {
  const db = fresh()
  const books = libraries.ensure(db, { mediaType: 'audiobooks', name: 'B', rootPath: '/books' })
  const music = libraries.ensure(db, { mediaType: 'music', name: 'M', rootPath: '/music' })
  for (let i = 1; i <= 4; i++) scans.start(db, books.id, { startedAt: `2026-0${i}-01T00:00:00.000Z` })
  for (let i = 1; i <= 4; i++) scans.start(db, music.id, { startedAt: `2026-0${i}-01T00:00:00.000Z` })

  scans.prune(db, books.id, 3)

  assert.equal(scans.listForLibrary(db, books.id).length, 3)
  assert.equal(scans.listForLibrary(db, music.id).length, 4)
  db.close()
})

test('scans: a scan still running at startup was cut off, and is marked cancelled', () => {
  const db = fresh()
  // seed() leaves one scan of its own mid-lookup.
  const { library, scanId: seeded } = seed(db)
  const libraryId = library.id
  const done = scans.start(db, libraryId, { startedAt: '2026-01-01T00:00:00.000Z' })
  scans.update(db, done, { status: 'done', finishedAt: '2026-01-01T00:01:00.000Z' })
  const walking = scans.start(db, libraryId, { startedAt: '2026-01-02T00:00:00.000Z' })
  const lookingUp = scans.start(db, libraryId, { startedAt: '2026-01-03T00:00:00.000Z', status: 'enriching' })

  assert.equal(scans.settleInterrupted(db, '2026-01-04T00:00:00.000Z'), 3)
  assert.equal(scans.get(db, seeded).status, 'cancelled')
  assert.equal(scans.get(db, done).status, 'done', 'a finished scan is left alone')
  assert.equal(scans.get(db, walking).status, 'cancelled')
  assert.equal(scans.get(db, lookingUp).status, 'cancelled')
  assert.equal(scans.get(db, lookingUp).finishedAt, '2026-01-04T00:00:00.000Z')
  assert.equal(scans.settleInterrupted(db), 0, 'and there is nothing left to settle')
  db.close()
})
