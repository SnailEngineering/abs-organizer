const path = require('path')
const { parseEpisodeName, seasonFromFolder } = require('./episode')
const { sidecarsFor } = require('../../../shared/sidecars.mjs')
const { EXTRAS_RE, videoFiles, contentDirs } = require('../video')

// What makes a file an episode.
//
// Television inverts what the other types assume. An audiobook is a folder and
// a film is usually one; an *episode* is a file, and the folders above it —
// the show and the season — are containers whose names the episode's own move
// corrects. So no directory is ever an item here: the walk recurses through
// shows and seasons, and every video file it passes is an episode.

// True when a folder holds episodes. Preflight asks this of a destination's
// ancestors before a folder move; television does not make folder moves, so it
// answers honestly and is never consulted.
function looksLikeItemFolder(entries) {
  return videoFiles(entries).length > 0
}

// The fields this type reads off a file's name alone. The season may be absent
// here and come from the folder instead, which is `seasonFor` below — this one
// only ever sees a name.
function fieldsFromName(name) {
  const { show, season, episodes, absolute, date, title } = parseEpisodeName(name)
  return { showFromName: show, season, episodes, absolute, date, episodeTitle: title }
}

// The season an episode is in: what its own name says, or failing that what
// the folder holding it says. A file called `S01E03.mkv` in `Season 01` is in
// season one twice over; one called `03.mkv` is in it only by its folder.
function seasonFor(fileName, dirName) {
  const fromName = parseEpisodeName(fileName).season
  return fromName ?? seasonFromFolder(dirName)
}

// No folder is ever an episode. Extras are skipped by name so a featurette
// does not become an episode of the show it belongs to.
async function detectItem({ dir, entries, subdirs }) {
  if (EXTRAS_RE.test(path.basename(dir))) return { kind: 'skip', reason: 'extras folder' }
  if (contentDirs(subdirs).length === 0 && videoFiles(entries).length === 0) {
    return { kind: 'skip', reason: 'no video files' }
  }
  return { kind: 'recurse' }
}

// Every video file the walk passes is an episode — unless it is sitting at the
// library root, where there is no show folder to say what it belongs to.
// Guessing a show from a filename alone is how episodes end up filed under the
// wrong series, so those are reported instead.
function filesIn({ dir, entries, depth }) {
  const dirName = path.basename(dir)

  return videoFiles(entries).map(e => {
    if (depth === 0) {
      return { name: e.name, kind: 'skip', reason: 'not inside a show folder' }
    }
    return {
      name: e.name,
      kind: 'item',
      fields: {
        ...fieldsFromName(e.name),
        season: seasonFor(e.name, dirName),
        // Subtitles, .nfo and artwork share the episode's name and have to be
        // renamed with it.
        sidecars: sidecarsFor(e.name, entries),
      },
    }
  })
}

module.exports = { detectItem, looksLikeItemFolder, filesIn, fieldsFromName, seasonFor }
