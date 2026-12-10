const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { moveFolder, planBatch, readLog, readRaw, moveLogPath } = require('../src/main/executor')
const { listBatches, planUndo, executeUndo } = require('../src/main/history')

function tmpLib() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'abs-exec-'))
}

function mkBook(root, rel, files = ['a.m4b']) {
  const dir = path.join(root, rel)
  fs.mkdirSync(dir, { recursive: true })
  for (const f of files) fs.writeFileSync(path.join(dir, f), 'audio')
  return dir
}

test('moveFolder: relocates a folder and journals the move', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Books', 'Galaxy in Flames [B076B516QM]'))
  const to = path.join(root, 'Dan Abnett', 'The Horus Heresy', '13 - Galaxy in Flames [B076B516QM]')

  const batchId = planBatch(root, [{ path: from, proposedPath: to }])
  const result = await moveFolder({ path: from, proposedPath: to }, root, batchId)

  assert.equal(result.status, 'moved')
  assert.ok(fs.existsSync(path.join(to, 'a.m4b')))
  assert.ok(!fs.existsSync(from))

  const entries = readLog(root)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].status, 'moved')
  assert.equal(entries[0].to, to)
})

test('moveFolder: never touches files inside the book folder', async () => {
  const root = tmpLib()
  const from = mkBook(root, 'Some Book', ['01 track.mp3', 'cover.jpg', 'metadata.json'])
  const to = path.join(root, 'An Author', 'Some Book [B00XXXXXXX]')

  await moveFolder({ path: from, proposedPath: to }, root, planBatch(root, [{ path: from, proposedPath: to }]))

  assert.deepEqual(fs.readdirSync(to).sort(), ['01 track.mp3', 'cover.jpg', 'metadata.json'])
})

test('moveFolder: preflight approves a case-only rename, and the executor must not then refuse it', async () => {
  // On a case-insensitive volume `to` already exists and is `from` itself —
  // preflight's sameEntry() check knows that; the executor used to reject it
  // anyway with a plain existsSync(to), so a capitalisation fix could pass
  // review and then fail at execute time.
  const root = tmpLib()
  const from = mkBook(root, path.join('Author', 'brandon sanderson'))
  const to = path.join(root, 'Author', 'Brandon Sanderson')

  const result = await moveFolder({ path: from, proposedPath: to }, root, planBatch(root, [{ path: from, proposedPath: to }]))

  // Only meaningful where the filesystem is case-insensitive (macOS, Windows);
  // elsewhere `to` never existed in the first place and this was always fine.
  assert.equal(result.status, 'moved', result.reason)
  assert.ok(fs.existsSync(path.join(to, 'a.m4b')))
})

test('undo: a case-only rename can be put back', async () => {
  // The executor lets a capitalisation fix through; undo checked the original
  // name with a plain existsSync, which on a case-insensitive volume is the
  // folder itself, and refused it as occupied.
  const root = tmpLib()
  const from = mkBook(root, path.join('Author', 'brandon sanderson'))
  const to = path.join(root, 'Author', 'Brandon Sanderson')
  const batchId = planBatch(root, [{ path: from, proposedPath: to }])
  const moved = await moveFolder({ path: from, proposedPath: to }, root, batchId)
  assert.equal(moved.status, 'moved', moved.reason)

  const [plan] = planUndo(root, batchId)
  assert.equal(plan.ok, true, plan.reason)
  const [result] = await executeUndo(root, batchId)
  assert.equal(result.status, 'undone', result.reason)
  assert.deepEqual(fs.readdirSync(path.join(root, 'Author')), ['brandon sanderson'])
})

test('moveFolder: refuses an occupied destination without disturbing it', async () => {
  const root = tmpLib()
  const from = mkBook(root, 'Source', ['from.m4b'])
  const to = mkBook(root, path.join('Author', 'Target'), ['existing.m4b'])

  const result = await moveFolder({ path: from, proposedPath: to }, root, planBatch(root, [{ path: from, proposedPath: to }]))

  assert.equal(result.status, 'error')
  assert.match(result.reason, /already exists/)
  assert.deepEqual(fs.readdirSync(to), ['existing.m4b'])
  assert.ok(fs.existsSync(from), 'source must survive a failed move')
})

test('moveFolder: prunes the emptied author folder but never the library root', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Old Author', 'Book'))
  const to = path.join(root, 'New Author', 'Book [B00XXXXXXX]')

  await moveFolder({ path: from, proposedPath: to }, root, planBatch(root, [{ path: from, proposedPath: to }]))

  assert.ok(!fs.existsSync(path.join(root, 'Old Author')), 'emptied author folder should be pruned')
  assert.ok(fs.existsSync(root), 'library root must never be pruned')
})

test('moveFolder: a folder holding only what the OS left in it counts as empty', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Old Author', 'Series', 'Book'))
  fs.writeFileSync(path.join(root, 'Old Author', 'Series', '.DS_Store'), 'finder')
  fs.writeFileSync(path.join(root, 'Old Author', '._Series'), 'appledouble')
  fs.writeFileSync(path.join(root, 'Old Author', 'Thumbs.db'), 'explorer')
  fs.writeFileSync(path.join(root, '.DS_Store'), 'root junk')
  const to = path.join(root, 'New Author', 'Book')

  await moveFolder({ path: from, proposedPath: to }, root, planBatch(root, [{ path: from, proposedPath: to }]))

  assert.ok(!fs.existsSync(path.join(root, 'Old Author')), 'every emptied level is pruned, junk and all')
  assert.ok(fs.existsSync(path.join(root, '.DS_Store')), "the root's own junk is not this move's business")
})

test('moveFolder: junk beside something real keeps the folder, and the junk', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Author', 'Book'))
  fs.writeFileSync(path.join(root, 'Author', '.DS_Store'), 'finder')
  fs.writeFileSync(path.join(root, 'Author', 'cover.jpg'), 'art')
  fs.mkdirSync(path.join(root, 'Other', 'Nested'), { recursive: true })
  const from2 = mkBook(root, path.join('Other', 'Book'))
  const to = path.join(root, 'New', 'Book')
  const to2 = path.join(root, 'New', 'Book 2')
  const batch = planBatch(root, [{ path: from, proposedPath: to }, { path: from2, proposedPath: to2 }])

  await moveFolder({ path: from, proposedPath: to }, root, batch)
  await moveFolder({ path: from2, proposedPath: to2 }, root, batch)

  assert.ok(fs.existsSync(path.join(root, 'Author', '.DS_Store')), 'nothing is deleted from a folder that stays')
  assert.ok(fs.existsSync(path.join(root, 'Other', 'Nested')), 'an empty folder inside is somebody\'s, and keeps its parent')
})

test('moveLog: is append-only, so a batch does not rewrite earlier entries', async () => {
  const root = tmpLib()
  const a = mkBook(root, 'A')
  const b = mkBook(root, 'B')

  const batch1 = planBatch(root, [{ path: a, proposedPath: path.join(root, 'X', 'A') }])
  await moveFolder({ path: a, proposedPath: path.join(root, 'X', 'A') }, root, batch1)
  const afterFirst = fs.readFileSync(moveLogPath(root), 'utf8')

  const batch2 = planBatch(root, [{ path: b, proposedPath: path.join(root, 'Y', 'B') }])
  await moveFolder({ path: b, proposedPath: path.join(root, 'Y', 'B') }, root, batch2)
  const afterSecond = fs.readFileSync(moveLogPath(root), 'utf8')

  assert.ok(afterSecond.startsWith(afterFirst), 'existing log content must be preserved verbatim')
  assert.equal(readLog(root).length, 2)
})

test('moveLog: an interrupted batch still reads as planned-but-unsettled', () => {
  const root = tmpLib()
  const from = mkBook(root, 'Interrupted')
  planBatch(root, [{ path: from, proposedPath: path.join(root, 'Z', 'Interrupted') }])

  // No terminal event was ever written, standing in for a crash mid-batch.
  const entries = readLog(root)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].status, 'planned')
})

test('moveLog: a torn trailing line does not destroy the rest of the journal', async () => {
  const root = tmpLib()
  const from = mkBook(root, 'Good')
  const to = path.join(root, 'Author', 'Good')
  await moveFolder({ path: from, proposedPath: to }, root, planBatch(root, [{ path: from, proposedPath: to }]))

  fs.appendFileSync(moveLogPath(root), '{"event":"moved","batchId":"tor')

  const entries = readLog(root)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].status, 'moved')
})

test('moveLog: reads a legacy JSON-array log', () => {
  const root = tmpLib()
  fs.writeFileSync(moveLogPath(root), JSON.stringify([
    { batchId: 'old1', from: '/lib/a', to: '/lib/b', status: 'moved', timestamp: '2026-01-01T00:00:00.000Z' },
  ], null, 2))

  const entries = readLog(root)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].status, 'moved')
  assert.equal(listBatches(root)[0].counts.moved, 1)
})

test('history: a completed batch is listed and reversible', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Books', 'Wanderer'))
  const to = path.join(root, 'An Author', 'Wanderer [B00XXXXXXX]')
  const batchId = planBatch(root, [{ path: from, proposedPath: to }])
  await moveFolder({ path: from, proposedPath: to }, root, batchId)

  const [batch] = listBatches(root)
  assert.equal(batch.batchId, batchId)
  assert.equal(batch.counts.moved, 1)
  assert.equal(batch.undoable, true)

  const plan = planUndo(root, batchId)
  assert.equal(plan.length, 1)
  assert.equal(plan[0].ok, true)
})

test('history: undo puts the folder back and stops offering itself again', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Books', 'Wanderer'))
  const to = path.join(root, 'An Author', 'Wanderer [B00XXXXXXX]')
  const batchId = planBatch(root, [{ path: from, proposedPath: to }])
  await moveFolder({ path: from, proposedPath: to }, root, batchId)

  const results = await executeUndo(root, batchId)
  assert.equal(results.length, 1)
  assert.equal(results[0].status, 'undone')
  assert.ok(fs.existsSync(path.join(from, 'a.m4b')), 'book should be back at its original path')

  const batch = listBatches(root).find(b => b.batchId === batchId)
  assert.equal(batch.undoable, false, 'an undone batch must not offer undo again')
})

test('history: undo refuses when the original location is occupied', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Books', 'Wanderer'))
  const to = path.join(root, 'An Author', 'Wanderer [B00XXXXXXX]')
  const batchId = planBatch(root, [{ path: from, proposedPath: to }])
  await moveFolder({ path: from, proposedPath: to }, root, batchId)

  mkBook(root, path.join('Books', 'Wanderer'), ['squatter.m4b'])

  const [result] = await executeUndo(root, batchId)
  assert.equal(result.ok, false)
  assert.match(result.reason, /occupied/)
  assert.ok(fs.existsSync(to), 'the moved folder must stay put when undo cannot run')
})

test('history: batches are listed newest first', async () => {
  const root = tmpLib()
  const a = mkBook(root, 'A')
  const b = mkBook(root, 'B')
  const first = planBatch(root, [{ path: a, proposedPath: path.join(root, 'X', 'A') }])
  await moveFolder({ path: a, proposedPath: path.join(root, 'X', 'A') }, root, first)
  await new Promise(r => setTimeout(r, 5))
  const second = planBatch(root, [{ path: b, proposedPath: path.join(root, 'Y', 'B') }])
  await moveFolder({ path: b, proposedPath: path.join(root, 'Y', 'B') }, root, second)

  assert.deepEqual(listBatches(root).map(x => x.batchId), [second, first])
})

test('readRaw: every event is retained even after folding collapses them', async () => {
  const root = tmpLib()
  const from = mkBook(root, 'Book')
  const to = path.join(root, 'Author', 'Book')
  await moveFolder({ path: from, proposedPath: to }, root, planBatch(root, [{ path: from, proposedPath: to }]))

  assert.equal(readRaw(root).length, 2, 'planned + moved')
  assert.equal(readLog(root).length, 1, 'folded to one current state')
})

// --- a journal that cannot be written --------------------------------------

// moves.log replaced by a directory: every append fails, as it would on a
// full disk or a dropped share.
function breakJournal(root) {
  fs.rmSync(moveLogPath(root), { force: true })
  fs.mkdirSync(moveLogPath(root))
}

test('moveFolder: a move that landed but could not be journalled is reported as moved, with the warning', async () => {
  const root = tmpLib()
  const from = mkBook(root, path.join('Books', 'Wanderer'))
  const to = path.join(root, 'An Author', 'Wanderer')
  const batchId = planBatch(root, [{ path: from, proposedPath: to }])
  breakJournal(root)

  const result = await moveFolder({ path: from, proposedPath: to }, root, batchId)
  assert.equal(result.status, 'moved', 'the folder did move, and saying otherwise would be wrong')
  assert.match(result.journalError, /moves\.log could not be written/)
  assert.ok(fs.existsSync(path.join(to, 'a.m4b')))
})

test('moveFolder: a failure that also cannot be journalled does not throw', async () => {
  const root = tmpLib()
  const from = mkBook(root, 'Source', ['from.m4b'])
  const to = mkBook(root, path.join('Author', 'Target'), ['existing.m4b'])
  const batchId = planBatch(root, [{ path: from, proposedPath: to }])
  breakJournal(root)

  const result = await moveFolder({ path: from, proposedPath: to }, root, batchId)
  assert.equal(result.status, 'error')
})

test('undo: each operation is journalled as it lands, and a journal failure is reported, not thrown', async () => {
  const root = tmpLib()
  const a = mkBook(root, path.join('Books', 'A'))
  const b = mkBook(root, path.join('Books', 'B'))
  const proposals = [
    { path: a, proposedPath: path.join(root, 'Author', 'A') },
    { path: b, proposedPath: path.join(root, 'Author', 'B') },
  ]
  const batchId = planBatch(root, proposals)
  for (const p of proposals) await moveFolder(p, root, batchId)

  const seen = []
  const results = await executeUndo(root, batchId, {
    onProgress: p => {
      seen.push(p.current)
      // By the second operation, the first is already in the log.
      if (p.current === 2) {
        assert.equal(readLog(root).filter(e => e.batchId === batchId && e.status === 'undone').length, 1)
        breakJournal(root)
      }
    },
  })
  assert.deepEqual(seen, [1, 2])
  assert.deepEqual(results.map(r => r.status), ['undone', 'undone'])
  assert.equal(results[0].journalError, undefined)
  assert.match(results[1].journalError, /moves\.log could not be written/)
  assert.ok(fs.existsSync(path.join(b, 'a.m4b')), 'the second folder was still put back')
})
