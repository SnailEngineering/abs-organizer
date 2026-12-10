const fs = require('fs')
const path = require('path')
const { isInsideRoot } = require('./paths')
const { fileMoves } = require('../shared/sidecars.mjs')
const { sameEntry } = require('./preflight')

// moves.log is an append-only event journal, one JSON object per line:
//   { event: 'planned'|'moved'|'failed'|'skipped'|'undone',
//     batchId, from, to, timestamp, kind?, group?, reason?, reverses? }
//
// `kind` is 'folder' or 'file'. Entries written before file moves existed have
// none and read as 'folder', which is what they all were.
//
// `group` ties the several renames one file item implies — the video and its
// subtitles, its .nfo, its artwork — into one operation, so undo reverses the
// set rather than half of it. Folder moves have no group and stand alone.
//
// Every move is announced as `planned` before the batch runs and settled with
// a second event afterwards, so a crash mid-batch still leaves an accurate
// record of what was attempted and what landed. Readers fold the events back
// into one current state per move.
//
// It was previously a single JSON array rewritten in full for every entry:
// O(n^2) whole-file writes across a network mount for a large batch, each one
// a truncate-then-write that would take the entire move history down with a
// crash, and with it every past batch's undo. Appending a line cannot destroy
// what is already on disk.

const LOG_NAME = 'moves.log'
const TERMINAL = new Set(['moved', 'failed', 'skipped', 'undone'])

function moveLogPath(libraryPath) {
  return path.join(libraryPath, LOG_NAME)
}

function readRaw(libraryPath) {
  let text
  try {
    text = fs.readFileSync(moveLogPath(libraryPath), 'utf8')
  } catch {
    return []
  }

  const trimmed = text.trim()
  if (!trimmed) return []

  // Logs written before the switch to line-delimited events are a single
  // JSON array. Read them so history and undo keep working across the change.
  if (trimmed.startsWith('[')) {
    try {
      const legacy = JSON.parse(trimmed)
      return Array.isArray(legacy)
        ? legacy.map(e => ({ ...e, event: e.event ?? e.status ?? 'planned' }))
        : []
    } catch {
      return []
    }
  }

  const events = []
  for (const line of trimmed.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try { events.push(JSON.parse(s)) } catch { /* skip a torn trailing line */ }
  }
  return events
}

// Fold the event stream into one entry per (batch, source), latest state
// winning. A `planned` that never received a terminal event stays `planned`,
// which is exactly how an interrupted batch should read.
function readLog(libraryPath) {
  const byKey = new Map()
  for (const e of readRaw(libraryPath)) {
    if (!e || !e.from) continue
    const key = `${e.batchId ?? ''} ${e.from}`
    const prev = byKey.get(key)
    const status = e.event ?? e.status ?? 'planned'
    if (prev && TERMINAL.has(prev.status) && !TERMINAL.has(status)) continue
    byKey.set(key, {
      batchId: e.batchId,
      from: e.from,
      to: e.to ?? prev?.to ?? null,
      status,
      // A journal written before file moves existed says nothing about kind,
      // and everything in it was a folder.
      kind: e.kind ?? prev?.kind ?? 'folder',
      group: e.group ?? prev?.group,
      timestamp: e.timestamp,
      plannedAt: prev?.plannedAt ?? (status === 'planned' ? e.timestamp : undefined),
      reason: e.reason,
      reverses: e.reverses ?? prev?.reverses,
    })
  }
  return [...byKey.values()]
}

function appendEvents(libraryPath, events) {
  if (!libraryPath || events.length === 0) return
  const payload = events.map(e => JSON.stringify(e)).join('\n') + '\n'
  // One append of one complete buffer: the kernel will not interleave it with
  // another writer, and a failure leaves prior lines untouched.
  fs.appendFileSync(moveLogPath(libraryPath), payload)
}

function newBatchId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function planBatch(libraryPath, proposals) {
  const batchId = newBatchId()
  const timestamp = new Date().toISOString()
  const events = []
  for (const p of proposals) {
    // A file item announces every rename it implies, not just the video's, so
    // a crash between planning and moving still leaves a record naming each
    // file that was about to be touched.
    const moves = p.kind === 'file'
      ? fileMoves({ from: p.path, to: p.proposedPath ?? null, sidecars: p.sidecars })
      : [{ from: p.path, to: p.proposedPath ?? null }]
    for (const m of moves) {
      events.push({
        event: 'planned',
        batchId,
        from: m.from,
        to: m.to,
        kind: p.kind === 'file' ? 'file' : 'folder',
        ...(p.kind === 'file' ? { group: p.path } : {}),
        timestamp,
      })
    }
  }
  appendEvents(libraryPath, events)
  return batchId
}

// Appending to moves.log can fail — the NAS dropped, the disk filled — and
// it must never turn a move that landed into an exception that escapes the
// batch. The caller then skipped relocating the scan and mirroring the batch
// for moves that really happened, which is the database disagreeing with the
// disk. So the failure is returned, and becomes part of that move's result.
function record(libraryPath, batchId, entry) {
  if (!libraryPath || !batchId) return null
  return tryAppend(libraryPath, [{ ...entry, batchId, timestamp: new Date().toISOString() }])
}

function tryAppend(libraryPath, events) {
  try {
    appendEvents(libraryPath, events)
    return null
  } catch (err) {
    return `moves.log could not be written: ${err.message}`
  }
}

// A move that happened but could not be journalled still happened. It is
// reported as moved, with a warning: undo cannot see it, and the user needs
// to know that rather than find out when they look for it.
const withJournal = (result, journalError) => (journalError ? { ...result, journalError } : result)

async function moveFolder(proposal, libraryPath, batchId) {
  const { path: from, proposedPath: to } = proposal

  if (!to || from === to) {
    record(libraryPath, batchId, { event: 'skipped', from, to, kind: 'folder', reason: 'no change' })
    return { from, to, status: 'skipped', reason: 'no change' }
  }

  try {
    fs.mkdirSync(path.dirname(to), { recursive: true })

    // On a case-insensitive volume, `to` can already exist and be `from`
    // itself — that is exactly the capitalisation fix this tool proposes, not
    // a real collision. Preflight already lets it through with the same check.
    if (fs.existsSync(to) && !sameEntry(from, to)) {
      record(libraryPath, batchId, { event: 'failed', from, to, kind: 'folder', reason: 'destination already exists' })
      return { from, to, status: 'error', reason: 'destination already exists' }
    }

    fs.renameSync(from, to)
  } catch (err) {
    record(libraryPath, batchId, { event: 'failed', from, to, kind: 'folder', reason: err.message })
    return { from, to, status: 'error', reason: err.message }
  }

  // Outside the try: from here on the folder has moved, and nothing that
  // goes wrong can make that a failure.
  pruneEmptyAncestors(path.dirname(from), libraryPath)
  const journalError = record(libraryPath, batchId, { event: 'moved', from, to, kind: 'folder' })
  return withJournal({ from, to, status: 'moved', timestamp: new Date().toISOString() }, journalError)
}

// Files an OS leaves in a folder on its own account: Finder's view settings
// and AppleDouble resource forks (routine on a NAS browsed from a Mac), and
// Explorer's thumbnail cache and folder settings. A folder holding only these
// is empty to anyone who looks at it, and leaving it behind after a move is
// exactly the clutter this tool exists to remove.
const OS_JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.localized'])
const isOsJunk = name => OS_JUNK.has(name) || name.startsWith('._')

// Tidy up the container folders an item just vacated, as far up as they are
// empty: a track moved out of `Artist/Album/CD1/` can empty all three.
// Bounded by the library root: an unguarded walk upwards from an arbitrary
// path has no business calling rmdir, even where the current call sites
// cannot reach past it.
//
// The junk is only deleted once it is the *only* thing in the folder, and only
// files — a folder inside is somebody's, and keeps its parent alive.
function pruneEmptyAncestors(dir, libraryPath) {
  if (!libraryPath) return
  if (!isInsideRoot(dir, libraryPath)) return
  if (path.resolve(dir) === path.resolve(libraryPath)) return

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    if (!entries.every(e => e.isFile() && isOsJunk(e.name))) return
    for (const e of entries) fs.unlinkSync(path.join(dir, e.name))
    fs.rmdirSync(dir)
  } catch {
    return // dir may already be gone or protected
  }
  pruneEmptyAncestors(path.dirname(dir), libraryPath)
}

// The second of the two places `capabilities.renamesFiles` is enforced.
// Preflight is the first and rejects a file move long before here; this exists
// so that no path into the executor — a stale renderer, a future caller, a bug
// in the dispatch above — can rename a file for a media type that has not
// declared it. Audiobooks never will: AudioBookshelf re-identifies moved
// folders by content hash, and renaming what is inside one breaks that.
const REFUSED = 'this media type does not rename files'

async function moveFile(proposal, libraryPath, batchId, { renamesFiles = false } = {}) {
  const { path: from, proposedPath: to } = proposal

  if (!renamesFiles) {
    record(libraryPath, batchId, { event: 'failed', from, to, kind: 'file', reason: REFUSED })
    return { from, to, status: 'error', reason: REFUSED }
  }

  if (!to || from === to) {
    record(libraryPath, batchId, { event: 'skipped', from, to, kind: 'file', reason: 'no change' })
    return { from, to, status: 'skipped', reason: 'no change' }
  }

  const moves = fileMoves({ from, to, sidecars: proposal.sidecars })
  const done = []

  try {
    fs.mkdirSync(path.dirname(to), { recursive: true })
    for (const move of moves) {
      // Checked again here rather than trusted from preflight: a sidecar's
      // destination can be taken by the file moved a line earlier. Excludes
      // the case-only-rename case, the same way the folder move does above.
      if (fs.existsSync(move.to) && !sameEntry(move.from, move.to)) {
        throw new Error(`destination already exists: ${path.basename(move.to)}`)
      }
      fs.renameSync(move.from, move.to)
      done.push(move)
    }
  } catch (err) {
    // Put back whatever landed. A film renamed without its subtitles is worse
    // than one left alone: the server matched them by name and no longer can.
    for (const move of done.reverse()) {
      try { fs.renameSync(move.to, move.from) } catch { /* best effort */ }
    }
    record(libraryPath, batchId, { event: 'failed', from, to, kind: 'file', group: from, reason: err.message })
    return { from, to, status: 'error', reason: err.message }
  }

  const timestamp = new Date().toISOString()
  const journalError = tryAppend(libraryPath, done.reverse().map(move => ({
    event: 'moved', batchId, from: move.from, to: move.to, kind: 'file', group: from, timestamp,
  })))
  pruneEmptyAncestors(path.dirname(from), libraryPath)

  return withJournal({ from, to, status: 'moved', timestamp, files: moves }, journalError)
}

// One entry point, so the caller does not choose which guard applies.
function move(proposal, libraryPath, batchId, capabilities = {}) {
  return proposal?.kind === 'file'
    ? moveFile(proposal, libraryPath, batchId, capabilities)
    : moveFolder(proposal, libraryPath, batchId)
}

module.exports = {
  move, moveFolder, moveFile, planBatch, readLog, readRaw, appendEvents, moveLogPath,
  pruneEmptyAncestors, REFUSED,
}
