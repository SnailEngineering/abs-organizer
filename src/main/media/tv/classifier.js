const { parseEpisodeName, seasonFromFolder, isSpecial, isMultiEpisode } = require('./episode')

// The single most notable thing about an episode file's name and place,
// answered from those two alone. What metadata later disagrees with is an
// issue, not a classification.

// A season folder already written the way both media servers read it.
const CANONICAL_SEASON_RE = /^Season \d{2,}$/

// The show a file belongs to is the folder at the top of its path — not
// anything in its own name, which on a scene release is an abbreviation.
function showFolderOf(item) {
  return item.segments?.[0] ?? null
}

// The folder directly holding the episode, when that is not the show folder
// itself. A show with no season folders is a real arrangement, not a missing
// one.
function seasonFolderOf(item) {
  const segments = item.segments ?? []
  return segments.length >= 3 ? segments[segments.length - 2] : null
}

function classify(item) {
  const parsed = parseEpisodeName(item.folderName)

  // Nothing in the name says which episode this is, and nothing in the folder
  // makes up for it. Guessing would file it as some other episode.
  if (item.season == null && !parsed.absolute && !parsed.date) return 'unnumbered'
  if (item.episodes?.length === 0 && !parsed.absolute && !parsed.date) return 'unnumbered'

  if (isMultiEpisode(item.episodes)) return 'multi_episode'
  if (isSpecial(item.season)) return 'special'

  const seasonFolder = seasonFolderOf(item)
  if (seasonFolder && !CANONICAL_SEASON_RE.test(seasonFolder)) return 'season_folder'
  if (!seasonFolder) return 'no_season_folder'

  return 'clean'
}

function classifyAll(items) {
  return items.map(item => {
    // The show and season folders as they stand, carried alongside so the
    // provider is asked about the folder's spelling rather than the file's.
    const show = showFolderOf(item)
    const seasonFolder = seasonFolderOf(item)
    return {
      ...item,
      show,
      seasonFolder,
      // A season stated by neither the file nor its folder stays unknown.
      season: item.season ?? seasonFromFolder(seasonFolder),
      classification: classify({ ...item, show, segments: item.segments }),
    }
  })
}

module.exports = { classify, classifyAll, showFolderOf, seasonFolderOf }
