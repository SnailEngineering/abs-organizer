const path = require('path')
const { parseTrackName } = require('./track')
const { discFromFolder, isDiscFolder } = require('./folder-name')
const { audioFiles } = require('./audio')
const { sidecarsFor } = require('../../../shared/sidecars.mjs')

// What makes a file a track.
//
// A track is a *file*, the way an episode is: the artist and album folders
// above it are containers whose names a track's own move corrects, and the
// executor prunes the ones it empties. So no directory is ever an item here.
//
// Where television has a season folder between the show and the episode, a
// multi-disc set has a disc folder — but it is not a path role. Both media
// servers read a multi-disc album from the track names ("1-01", "2-04") in one
// album folder, so the disc is carried in the file name and the disc folder is
// flattened away by the move.

// Folders a ripper leaves beside the music. None of them hold audio, so the
// walk would skip them anyway; naming them means the scan says why.
const NOT_MUSIC_RE = /^(?:artwork|scans?|covers?|logs?|firmware|@eadir|\.@__thumb)$/i

// True when a folder holds tracks. Preflight asks this of a destination's
// ancestors before a folder move; music makes none, so it answers honestly and
// is never consulted.
function looksLikeItemFolder(entries) {
  return audioFiles(entries).length > 0
}

// The fields this type reads off a file's name alone — the weakest of the
// signals music has, and the only one the other types ever get.
function fieldsFromName(name) {
  const { disc, track, title } = parseTrackName(name)
  return { nameDisc: disc, nameTrack: track, nameTitle: title }
}

// No folder is ever a track.
async function detectItem({ dir, entries, subdirs }) {
  const name = path.basename(dir)
  if (NOT_MUSIC_RE.test(name)) return { kind: 'skip', reason: 'not music' }
  if (subdirs.length === 0 && audioFiles(entries).length === 0) {
    return { kind: 'skip', reason: 'no audio files' }
  }
  return { kind: 'recurse' }
}

// Every audio file the walk passes is a track — unless it is sitting at the
// library root, where there is no artist folder to say who it is by. A track
// with no tags and no folder above it cannot be placed without guessing, and
// guessing files somebody's B-side under the wrong name.
function filesIn({ dir, entries, depth }) {
  const folder = path.basename(dir)
  const discFolder = isDiscFolder(folder) ? folder : null
  // The album is the folder holding the track, or the one above it when the
  // track is inside "CD2".
  const albumFolder = discFolder ? path.basename(path.dirname(dir)) : folder

  return audioFiles(entries).map(e => {
    if (depth === 0) {
      return { name: e.name, kind: 'skip', reason: 'not inside an artist folder' }
    }
    return {
      name: e.name,
      kind: 'item',
      fields: {
        albumFolder,
        discFolder,
        // "CD2" says which disc even when the file name does not.
        folderDisc: discFromFolder(discFolder),
        // Lyrics, a per-track cue sheet, a `.nfo` — anything sharing the
        // track's name has to be renamed with it.
        sidecars: sidecarsFor(e.name, entries),
      },
    }
  })
}

// The album a track belongs to, as a path. Every track of one record shares
// it, which is what makes one tag-derived answer and one provider lookup do
// for all of them — a hundred-track box set must not ask a hundred times.
function albumKeyOf(item) {
  const segments = item.segments ?? []
  const container = segments.slice(0, -1)
  if (item.discFolder) container.pop()
  return container.join(path.sep)
}

// The artist folder: the top of the track's path, which is the one thing about
// a music library that is reliably where it looks.
function artistFolderOf(item) {
  return item.segments?.[0] ?? null
}

module.exports = {
  detectItem, looksLikeItemFolder, filesIn, fieldsFromName,
  albumKeyOf, artistFolderOf, NOT_MUSIC_RE,
}
