const path = require('path')

// What every video library agrees on, whatever is in it.
//
// Films and episodes are the same kind of file in the same kinds of folder:
// both keep their extras in folders a media server recognises by name, both
// have samples and trailers sitting beside the real thing, and both can be a
// ripped disc rather than a file. Two copies of these lists would drift.

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.avi', '.m4v', '.mov', '.wmv', '.flv', '.webm',
  '.mpg', '.mpeg', '.m2ts', '.ts', '.iso', '.divx', '.vob',
])

// Plex and Jellyfin both put extras in folders with these names. They hold
// video and are not the work, so without knowing them every featurette becomes
// an entry of its own and buries what it belongs to.
const EXTRAS_RE = /^(?:behind[\s._-]?the[\s._-]?scenes|featurettes?|deleted[\s._-]?scenes|interviews?|scenes|shorts?|trailers?|extras?|other|samples?|subs|subtitles|artwork|proof|screens?(?:hots?)?)$/i

// A ripped disc: the work is the folder holding these, not the folder itself.
const DISC_RIP_RE = /^(?:video_ts|bdmv|audio_ts|certificate)$/i

// A sample or a trailer beside the real thing. Both are video and neither is
// what the library is for.
const NOT_THE_WORK_RE = /(?:^|[\s._-])(?:sample|trailer|preview|teaser|proof|rarbg[\s._-]?com)(?:[\s._-]|$)/i

function isVideo(name) {
  return VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase())
}

// The video files in a directory that are the work itself.
function videoFiles(entries) {
  return (entries ?? []).filter(
    e => e.isFile() && isVideo(e.name) && !NOT_THE_WORK_RE.test(path.parse(e.name).name)
  )
}

// Subdirectories that are neither extras nor part of a ripped disc — the ones
// that might hold something in their own right.
function contentDirs(subdirs) {
  return (subdirs ?? []).filter(d => !EXTRAS_RE.test(d.name) && !DISC_RIP_RE.test(d.name))
}

module.exports = {
  VIDEO_EXTENSIONS, EXTRAS_RE, DISC_RIP_RE, NOT_THE_WORK_RE,
  isVideo, videoFiles, contentDirs,
}
