const { VIDEO_EXTENSION_RE, unseparate, stripNoise, tidy } = require('../release-noise')

// How an episode file's name is read.
//
// Every convention anyone has used is in a library somewhere: `S01E01`, the
// older `1x01`, two episodes in one file, specials in season zero, anime
// numbered straight through with no seasons at all, and daily shows numbered
// by date. What they have in common is that *something* in the name says which
// episode this is; the rest is the show, the title, and release noise.
//
// Nothing here reads the path. A file named `S01E03.mkv` says nothing about
// its show — that comes from the folders above it, which is the type's job to
// supply, not this file's.

// `S01E02`, `s1e2`, and the multi-episode forms: `S01E01E02`, `S01E01-E02`,
// `S01E01-02`. The trailing group is captured whole and picked apart below.
const SEASON_EPISODE_RE = /\bs(\d{1,4})[\s._-]*e(\d{1,4})((?:[\s._-]*(?:e|-)\s*\d{1,4})*)/i
// The older form, `1x01`, and `1x01x02`.
const CROSS_RE = /\b(\d{1,4})\s*x\s*(\d{1,4})((?:\s*x\s*\d{1,4})*)\b/i
// A daily show: `2021-05-03`, `2021.05.03`.
const DATE_RE = /\b(\d{4})[.\-_ ](\d{2})[.\-_ ](\d{2})\b/
// Anime numbered straight through, written as its own field between
// separators: `Show - 001 - Title`, `Show - 12 [Group]`. Deliberately narrow:
// a bare number anywhere in a name is far more often part of the title.
const ABSOLUTE_RE = /(?:^|\s[-–]\s)(\d{1,4})(?=\s*(?:[-–[(]|$))/

const num = s => parseInt(s, 10)

// The extra episode numbers in `E01E02` / `E01-E02` / `x01x02`.
function trailingNumbers(tail) {
  return [...String(tail ?? '').matchAll(/(\d{1,4})/g)].map(m => num(m[1]))
}

// Where the episode marker sits, so the show can be read from before it and
// the title from after it.
function findMarker(name) {
  const se = name.match(SEASON_EPISODE_RE)
  if (se) {
    return {
      season: num(se[1]),
      episodes: [num(se[2]), ...trailingNumbers(se[3])],
      at: se.index,
      length: se[0].length,
    }
  }

  const cross = name.match(CROSS_RE)
  if (cross) {
    return {
      season: num(cross[1]),
      episodes: [num(cross[2]), ...trailingNumbers(cross[3])],
      at: cross.index,
      length: cross[0].length,
    }
  }

  const date = name.match(DATE_RE)
  if (date) {
    return {
      season: null,
      episodes: [],
      date: `${date[1]}-${date[2]}-${date[3]}`,
      at: date.index,
      length: date[0].length,
    }
  }

  const absolute = name.match(ABSOLUTE_RE)
  if (absolute) {
    const at = absolute.index + absolute[0].length - absolute[1].length
    return { season: null, episodes: [], absolute: num(absolute[1]), at, length: absolute[1].length }
  }

  return null
}

// Split an episode file's name into what it says about itself.
//
// `season` is null when the name does not carry one — an anime numbered
// straight through, a daily show, or a file called plainly `03.mkv`. The
// season then has to come from the folder, which is not this function's to
// know.
function parseEpisodeName(name) {
  const raw = String(name ?? '').trim().replace(VIDEO_EXTENSION_RE, '')
  const cleaned = unseparate(raw)

  const marker = findMarker(cleaned)
  if (!marker) {
    return {
      show: tidy(stripNoise(cleaned)),
      season: null, episodes: [], absolute: null, date: null, title: '',
    }
  }

  const show = tidy(stripNoise(cleaned.slice(0, marker.at)))

  // What follows the marker is the episode title — and, on a scene release,
  // the file's own description with a release group stapled to the end. The
  // group is only cut when there was noise to cut it from: "Spider-Man" and
  // "x264-GROUP" have the same shape, and only one of them is a group.
  const tail = cleaned.slice(marker.at + marker.length)
  const noisy = stripNoise(tail) !== tail
  const title = tidy(stripNoise(noisy ? tail.replace(/(?<=\S)-[A-Za-z0-9]{2,15}\s*$/, '') : tail))

  return {
    show,
    season: marker.season ?? null,
    episodes: marker.episodes ?? [],
    absolute: marker.absolute ?? null,
    date: marker.date ?? null,
    title,
  }
}

// A season folder, in every spelling: `Season 01`, `Season1`, `S01`, `s 1`,
// and the two names a media server gives season zero.
const SEASON_FOLDER_RE = /^(?:season|series|s)[\s._-]*(\d{1,4})$/i
const SPECIALS_FOLDER_RE = /^(?:specials?|season\s*0+|extras?)$/i

// The season a folder name states, or null when it states none. Season zero is
// specials and is a real answer, so this returns a number rather than a truthy
// value.
function seasonFromFolder(name) {
  const trimmed = String(name ?? '').trim()
  if (SPECIALS_FOLDER_RE.test(trimmed)) return 0
  const m = trimmed.match(SEASON_FOLDER_RE)
  return m ? num(m[1]) : null
}

// Season zero is where a show's specials live, by every convention there is.
const isSpecial = season => season === 0
// More than one episode in a single file. It cannot be renamed to one episode's
// name without losing the other, which is why these are never bulk-approved.
const isMultiEpisode = episodes => (episodes?.length ?? 0) > 1

module.exports = {
  parseEpisodeName, seasonFromFolder, isSpecial, isMultiEpisode,
  SEASON_FOLDER_RE, SPECIALS_FOLDER_RE,
}

// --- how two episode names compare ---------------------------------------

const sameText = (a, b) => (a ?? '') === (b ?? '')
const sameEpisodes = (a, b) =>
  (a ?? []).length === (b ?? []).length && (a ?? []).every((n, i) => n === b[i])

// These keys are deliberately not `show`, `season` or `episode`: those are the
// *path roles* — the folders — and the diff keeps both sets in one object. A
// name part sharing a role's name would silently overwrite it, and the folder
// comparison would be lost.
function compare(a, b) {
  return {
    seasonNumber: a.season !== b.season,
    episodeNumber: !sameEpisodes(a.episodes, b.episodes),
    showInName: !sameText(a.show, b.show),
    episodeTitle: !sameText(a.title, b.title),
  }
}

// The name parser as the shared diff consumes it.
const names = {
  parse: parseEpisodeName,
  compare,
  // Getting the season or the episode wrong files this under another episode
  // entirely. The title is structural too, which it is not for a book: a
  // media server reads an episode by its numbering, but a person reads the
  // library by its names, and "S01E03.mkv" tells them nothing.
  structural: ['seasonNumber', 'episodeNumber', 'episodeTitle', 'name'],
  order: ['seasonNumber', 'episodeNumber', 'showInName', 'episodeTitle'],
  labels: {
    seasonNumber: 'season number',
    episodeNumber: 'episode number',
    showInName: 'show name in the file',
    episodeTitle: 'episode title',
    // The core's own two, said the way a television library would say them.
    location: 'the show or season folder',
    name: 'how the file is named',
  },
}

module.exports.compare = compare
module.exports.names = names
