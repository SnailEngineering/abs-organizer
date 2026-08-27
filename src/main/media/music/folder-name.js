// Reading an album folder's name, and a disc folder's.
//
// The path is the weaker of the two signals here — the tags inside the files
// usually win — but it is the one that has to be *corrected*, and when a rip
// carries no tags at all it is the only thing left to search MusicBrainz with.

// Recorded music, not film: the first commercial discs are 1890s, and a
// release can be dated slightly ahead of now. Outside that a four-digit number
// is part of the title — "1979", "1999", "2112" are all albums.
const EARLIEST_YEAR = 1890
const yearCeiling = () => new Date().getFullYear() + 1

function isYear(n) {
  const y = Number(n)
  return Number.isInteger(y) && y >= EARLIEST_YEAR && y <= yearCeiling()
}

// What a ripper wrote about the *file* rather than the record. Deliberately
// narrow: this is only stripped where it is bracketed or unmistakable, because
// over-stripping renames an album after something it is not. "Flux", "Web" and
// "Cam" are all album titles somewhere, which is why the video types' much
// longer noise list is not reused here.
const NOISE = [
  /[[({][^\])}]*\b(?:flac|mp3|aac|ogg|opus|alac|wav|ape|wavpack|dsd)\b[^\])}]*[\])}]/gi,
  /[[({][^\])}]*\b(?:v0|v2|aps|apx|cbr|vbr|\d{3}\s?kbps|\d{3}k)\b[^\])}]*[\])}]/gi,
  /[[({][^\])}]*\b(?:16|24|32)\s?-?\s?bit\b[^\])}]*[\])}]/gi,
  /[[({][^\])}]*\b(?:44|48|88|96|176|192)(?:\.1)?\s?k?hz\b[^\])}]*[\])}]/gi,
  /[[({][^\])}]*\b(?:eac|xld|cdrip|web-?rip|webrip|vinyl-?rip|log|cue|scans?)\b[^\])}]*[\])}]/gi,
  /\{[^}]*\}/g,
]

// The bracketed qualifier that says *which* pressing this folder holds. Kept,
// not stripped: MusicBrainz has one entry per record and a library may hold
// both the original and the deluxe, and without this the two would propose the
// same folder and preflight would refuse the pair.
const EDITION_RE = /[[(]([^\])]*\b(?:deluxe|expanded|remaster(?:ed)?|anniversary|special|collector'?s|legacy|super|limited|bonus|mono|stereo|reissue|edition|version|mix)\b[^\])]*)[\])]/i

const LIVE_RE = /\b(?:live(?:\s+(?:at|in|from|album))?|unplugged|in\s+concert|bootleg)\b/i
const REMASTER_RE = /\b(?:re-?master(?:ed)?|remaster)\b/i
const BOX_SET_RE = /\b(?:box\s*-?\s*set|complete\s+(?:works|recordings|collection|studio\s+albums)|anthology|discography|the\s+collection)\b/i

// "CD1", "CD 2", "Disc 3", "Disk 2 - The Ballads", "Volume 2". A disc folder
// holds part of one record; it is not a record of its own.
const DISC_FOLDER_RE = /^(?:cd|disc|disk|vol(?:ume)?)[\s._-]*(\d{1,2})\b/i

function tidy(s) {
  return String(s ?? '')
    .replace(/[([{]\s*[)\]}]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.\-_,:;]+/, '')
    .replace(/[\s.\-_,:;]+$/, '')
    .trim()
}

function stripNoise(s) {
  let out = s
  for (const re of NOISE) out = out.replace(re, ' ')
  return out
}

// The disc number a folder name states, or null. Season-folder's counterpart:
// a track in "CD2" is on disc two even when nothing in its own name says so.
function discFromFolder(name) {
  const m = String(name ?? '').trim().match(DISC_FOLDER_RE)
  return m ? Number(m[1]) : null
}

// `{ album, year, edition, artist }` from an album folder's name.
//
// The artist is only read when the folder spells it out ahead of the album —
// "The Beatles - Abbey Road" — which is a real convention and the only one
// where the folder holds something its parent does not.
function parseAlbumFolder(name) {
  let rest = tidy(stripNoise(String(name ?? '')))

  const editionMatch = rest.match(EDITION_RE)
  const edition = editionMatch ? tidy(editionMatch[1]) : null
  if (editionMatch) rest = tidy(rest.slice(0, editionMatch.index) + ' ' + rest.slice(editionMatch.index + editionMatch[0].length))

  let year = null
  const takeYear = re => {
    const m = rest.match(re)
    if (m && isYear(m[1])) {
      year = m[1]
      rest = tidy(rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length))
      return true
    }
    return false
  }

  // "1969 - Abbey Road" and "[1969] Abbey Road" lead with it; "Abbey Road
  // (1969)" trails it. A bare four digits anywhere else is left alone — it is
  // far more likely to be the title.
  takeYear(/^[[(]?(\d{4})[\])]?\s*[-–—.]\s*/) ||
    takeYear(/^[[(](\d{4})[\])]\s*/) ||
    takeYear(/\s*[[(](\d{4})[\])]\s*$/) ||
    takeYear(/\s*[-–—]\s*(\d{4})\s*$/)

  // "The Beatles - Abbey Road". A guess, and knowingly a fallible one — "Songs
  // - Ohia" splits into an artist and an album that are neither. It is only
  // ever a hint for a search, and only when the tags said nothing: the folder
  // *above* is the better answer for who this is by, and is preferred.
  let artist = null
  const dash = rest.match(/^(.{2,60}?)\s+[-–—]\s+(.+)$/)
  if (dash && !/^\d+$/.test(dash[1])) {
    artist = tidy(dash[1])
    rest = tidy(dash[2])
  }

  return { album: tidy(rest), year, edition, artist }
}

const isLive = name => LIVE_RE.test(String(name ?? ''))
const isRemaster = name => REMASTER_RE.test(String(name ?? ''))
const isBoxSet = name => BOX_SET_RE.test(String(name ?? ''))
const isDiscFolder = name => DISC_FOLDER_RE.test(String(name ?? '').trim())

module.exports = {
  parseAlbumFolder, discFromFolder, isYear, isLive, isRemaster, isBoxSet, isDiscFolder,
  stripNoise, tidy, EARLIEST_YEAR, DISC_FOLDER_RE, EDITION_RE, BOX_SET_RE,
}
