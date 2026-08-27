const path = require('path')
const { parseMovieFolder } = require('./folder-name')
const { sidecarsFor } = require('../../../shared/sidecars.mjs')

// What makes a folder a movie. The shared scanner walks the tree, guards the
// depth and reports what it skipped; this answers the one question that
// differs per media type.

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.avi', '.m4v', '.mov', '.wmv', '.flv', '.webm',
  '.mpg', '.mpeg', '.m2ts', '.ts', '.iso', '.divx', '.vob',
])

// Plex and Jellyfin both put a film's extras in folders with these names. They
// hold video, so without knowing them every featurette becomes a movie of its
// own — and the film they belong to is buried under a dozen phantom entries.
const EXTRAS_RE = /^(?:behind[\s._-]?the[\s._-]?scenes|featurettes?|deleted[\s._-]?scenes|interviews?|scenes|shorts?|trailers?|extras?|specials?|other|samples?|subs|subtitles|artwork|proof|screens?(?:hots?)?)$/i

// A ripped disc: the film is the folder holding these, not the folder itself.
const DISC_RIP_RE = /^(?:video_ts|bdmv|audio_ts|certificate)$/i

// A sample or a trailer sitting loose beside the film. Both are video and
// neither is the movie, so a folder holding only these is not a movie folder.
const NOT_THE_FILM_RE = /(?:^|[\s._-])(?:sample|trailer|preview|teaser|proof|rarbg[\s._-]?com)(?:[\s._-]|$)/i

function isVideo(name) {
  return VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase())
}

function filmFiles(entries) {
  return entries.filter(e => e.isFile() && isVideo(e.name) && !NOT_THE_FILM_RE.test(path.parse(e.name).name))
}

// True when a folder holds the film itself — the same question preflight asks
// of a destination's ancestors, to be sure a movie is not about to be moved
// inside another movie.
function looksLikeItemFolder(entries) {
  return filmFiles(entries).length > 0
}

// The fields this type reads off a folder name, so an item rebuilt from its
// stored row carries what a fresh scan would have given it.
function fieldsFromName(name) {
  const { year, imdbId, tmdbId, edition } = parseMovieFolder(name)
  return { year, imdbId, tmdbId, edition }
}

// One folder, one verdict.
//
// The awkward case is a folder holding both video files and real subfolders —
// a genre shelf with one loose film left in it. Calling that one movie would
// hide everything underneath it, so the walk continues and the loose files are
// reported as strays instead.
async function detectItem({ dir, entries, subdirs }) {
  const name = path.basename(dir)
  if (EXTRAS_RE.test(name)) return { kind: 'skip', reason: 'extras folder' }

  const fields = fieldsFromName(name)
  const shelves = subdirs.filter(d => !EXTRAS_RE.test(d.name) && !DISC_RIP_RE.test(d.name))
  const films = filmFiles(entries)

  if (shelves.length === 0) {
    if (films.length > 0) return { kind: 'item', fields }
    // A ripped disc has no video file of its own — the stream is inside
    // VIDEO_TS or BDMV, and this folder is still the movie.
    if (subdirs.some(d => DISC_RIP_RE.test(d.name))) return { kind: 'item', fields: { ...fields, discRip: true } }
    return { kind: 'skip', reason: 'no video files' }
  }

  return { kind: 'recurse' }
}

// Video files that are not inside a folder of their own.
//
// Fixing one means moving a *file* — the film and its subtitles into a folder
// named after them — which is the one thing this app does not do unless asked.
// So it is a per-library setting: off, a loose film is reported and left
// alone; on, it becomes an item with a proposal like any other.
function strayFiles({ entries, options = {} }) {
  return filmFiles(entries).map(e => (
    options.foldFlatFiles
      ? {
          name: e.name,
          kind: 'item',
          // The subtitles, .nfo and artwork beside it, which have to travel
          // with it: a media server matched them by name.
          fields: { ...fieldsFromName(e.name), sidecars: sidecarsFor(e.name, entries) },
        }
      : {
          name: e.name,
          kind: 'skip',
          reason: 'loose video file — not in a folder of its own',
        }
  ))
}

module.exports = {
  detectItem, looksLikeItemFolder, strayFiles, fieldsFromName,
  VIDEO_EXTENSIONS, EXTRAS_RE, DISC_RIP_RE,
}
