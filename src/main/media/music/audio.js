const path = require('path')

// What counts as a track file, and what is only sitting next to one.
//
// A music folder is fuller than a film folder: beside the audio there is
// artwork, a cue sheet, a rip log, sometimes a playlist. None of those are the
// work, and none of them share a name with any one track, so they are neither
// items nor sidecars — they stay where they are and travel with the folder.
//
// `.m4b` is deliberately absent. It is the audiobook container, and a music
// library pointed at a shared drive should not start renaming books into
// track order.

const AUDIO_EXTENSIONS = new Set([
  '.flac', '.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wma',
  '.wav', '.aiff', '.aif', '.alac', '.ape', '.wv', '.mpc', '.dsf', '.dff',
  '.shn', '.tta',
])

// A hidden-track filler, a data track from a mixed-mode CD, or the silence a
// ripper writes for an unindexed pregap. Named, so they are not renamed into
// the running order as though they were songs.
const NOT_THE_WORK_RE = /(?:^|[\s._-])(?:pregap|data[\s._-]?track|silence|hidden[\s._-]?track)(?:[\s._-]|$)/i

function isAudio(name) {
  return AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase())
}

// The audio files in a directory that are the work itself. Dot-files are
// skipped: a macOS share leaves an AppleDouble `._track.flac` beside every
// real one and it parses as an empty file, not a track.
function audioFiles(entries) {
  return (entries ?? []).filter(
    e => e.isFile() &&
      !e.name.startsWith('.') &&
      isAudio(e.name) &&
      !NOT_THE_WORK_RE.test(path.parse(e.name).name)
  )
}

module.exports = { AUDIO_EXTENSIONS, NOT_THE_WORK_RE, isAudio, audioFiles }
