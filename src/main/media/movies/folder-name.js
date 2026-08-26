// How a movie folder's name is read: `Inception (2010)`, and everything a
// real library actually contains instead.
//
// Scene releases carry more punctuation than title —
// `The.Matrix.1999.2160p.UHD.BluRay.x265-TERMINAL` — and the parts that matter
// are the two at the front. Everything after the year is noise: resolution,
// source, codec, audio format, release group. It is stripped rather than
// searched on, because a provider tolerates a missing word far better than it
// tolerates "2160p UHD BluRay x265".

const VIDEO_EXTENSION_RE = /\.(mkv|mp4|avi|m4v|mov|wmv|flv|webm|mpg|mpeg|m2ts|ts|iso|divx|vob)$/i

// Film starts in 1888 and a library can hold a title announced a few years
// out. Anything outside that is a number that merely looks like a year —
// which is what keeps "Blade Runner 2049" a title rather than a title and a
// year, and it is the only thing that can tell those apart without asking a
// provider.
const FIRST_FILM_YEAR = 1888
const YEARS_AHEAD = 5

// An id someone has already written into the name, in the shapes Plex,
// Jellyfin and Radarr each use.
const IMDB_RE = /[[{(]\s*(?:imdb(?:id)?[-=:\s]*)?(tt\d{6,10})\s*[\]})]/i
const TMDB_RE = /[[{(]\s*tmdb(?:id)?[-=:\s]*(\d{1,9})\s*[\]})]/i

// A cut of the film, which is part of what a folder is for — two cuts of one
// title are two folders, not a duplicate. Longest forms first so "extended
// edition" is not read as bare "extended". The labels are written the way a
// folder should carry them, because that is where they end up.
const EDITIONS = [
  ["Director's Cut", /\bdirectors?[''`]?s?\s+cut\b/i],
  ['Extended Edition', /\bextended\s+(?:edition|cut|version)\b/i],
  ['Extended', /\bextended\b/i],
  ['Final Cut', /\bfinal\s+cut\b/i],
  ['Theatrical Cut', /\btheatrical(?:\s+(?:cut|edition|version))?\b/i],
  ['Special Edition', /\bspecial\s+edition\b/i],
  ['Ultimate Edition', /\bultimate\s+(?:edition|cut)\b/i],
  ["Collector's Edition", /\bcollectors?[''`]?s?\s+edition\b/i],
  ['Anniversary Edition', /\b(?:\d+th\s+)?anniversary\s+edition\b/i],
  ['Criterion', /\bcriterion(?:\s+collection)?\b/i],
  ['Redux', /\bredux\b/i],
  ['Uncut', /\buncut\b/i],
  ['Unrated', /\bunrated\b/i],
  ['Remastered', /\bre-?mastered\b/i],
  ['IMAX', /\bimax\b/i],
]

// Everything that describes the file rather than the film. Order does not
// matter; each is removed wherever it appears once the year has been found.
const NOISE = [
  /\b\d{3,4}[pi]\b/i,                                    // 720p, 1080i
  /\b(?:4k|8k|uhd|fhd|hd|sd)\b/i,
  /\b(?:blu-?ray|b[dr]-?rip|bd-?remux|remux|web-?dl|web-?rip|web|hd-?tv|hd-?rip|dvd-?rip|dvd-?scr|dvd|screener|telesync|cam|r5)\b/i,
  /\b(?:x\.?26[45]|h\.?26[45]|hevc|avc|xvid|divx|mpeg-?[24])\b/i,
  /\b(?:10-?bit|8-?bit|hdr10\+?|hdr|dolby\s*vision|dv|sdr)\b/i,
  /\b(?:aac|ac-?3|e-?ac-?3|dts(?:-?hd)?(?:-?ma)?|true-?hd|atmos|opus|flac|mp3)\b/i,
  /\b(?:dd\+?|ddp?)\s*[257][\.\s]\d\b/i,
  /\b[257][\.\s][01]\b/,                                  // bare 5.1 / 7.1 / 2.0
  /\b(?:proper|repack|internal|limited|multi|dual[\s-]?audio|subbed|dubbed|hardsub|retail)\b/i,
  /\b(?:yts(?:\.(?:mx|ag|lt))?|yify|rarbg|ettv|eztv|fgt|evo|sparks|amiable|geckos|ntb|cmrg)\b/i,
]

const currentYear = () => new Date().getFullYear()

function isYear(n) {
  const y = Number(n)
  return Number.isInteger(y) && y >= FIRST_FILM_YEAR && y <= currentYear() + YEARS_AHEAD
}

// Scene names use dots or underscores where a title has spaces. Converting
// unconditionally would take "S.W.A.T." apart, so it happens only when the
// separators clearly outnumber the spaces.
function unseparate(s) {
  const spaces = (s.match(/ /g) ?? []).length
  const dots = (s.match(/\./g) ?? []).length
  const unders = (s.match(/_/g) ?? []).length
  let out = unders > 0 ? s.replace(/_/g, ' ') : s
  if (dots > spaces) out = out.replace(/\./g, ' ')
  return out.replace(/\s+/g, ' ').trim()
}

// The year, and where in the string it was found. A parenthesised year is
// definitive; a bare one is taken only when it is a real film year and not the
// first word, so "1917 (2019)" keeps its title and "2001 A Space Odyssey"
// keeps its.
function findYear(s) {
  let last = null
  for (const m of s.matchAll(/[([{]\s*(\d{4})\s*[)\]}]/g)) {
    if (isYear(m[1])) last = { year: m[1], at: m.index, length: m[0].length }
  }
  if (last) return last

  for (const m of s.matchAll(/(?:^|[\s.\-_])(\d{4})(?=$|[\s.\-_])/g)) {
    const at = m.index + m[0].length - 4
    if (at > 0 && isYear(m[1])) last = { year: m[1], at, length: 4 }
  }
  return last
}

function stripNoise(s) {
  let out = s
  for (const re of NOISE) out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), ' ')
  return out
}

// A release group is whatever follows the last hyphen once the noise is gone —
// "-SPARKS", "-TERMINAL". Three things keep this off real titles, because
// "Alien - Covenant", "Spider-Man" and "X-MEN" all have the same shape:
//
//   - it only runs when no year was found. A release group always sits behind
//     the year, so with one in hand the tail has already been thrown away
//   - the group must be written in capitals, the way scene groups are, which
//     leaves "Alien - Covenant" alone
//   - what remains has to still be more than one word, which leaves "X-MEN"
//     and "Spider-Man" alone
function stripReleaseGroup(s) {
  const stripped = s.replace(/(?<=\S)\s*-\s*[A-Z0-9]{2,15}\s*$/, '')
  if (stripped === s) return s
  return stripped.trim().split(/\s+/).length > 1 ? stripped : s
}

function tidy(s) {
  return String(s)
    .replace(/[([{]\s*[)\]}]/g, ' ')      // brackets left empty by what was removed
    .replace(/\s+/g, ' ')
    .replace(/^[\s.\-_,:;]+/, '')
    .replace(/[\s.\-_,:;]+$/, '')
    .trim()
}

// Split "Inception (2010) Extended [1080p]" into the parts a proposal is built
// from. Everything is optional: a folder with nothing but a title parses to a
// title and nulls, which is a real arrangement rather than a failure.
function parseMovieFolder(name) {
  let rest = String(name ?? '').trim().replace(VIDEO_EXTENSION_RE, '')

  const imdb = rest.match(IMDB_RE)
  const imdbId = imdb ? imdb[1].toLowerCase() : null
  if (imdb) rest = rest.replace(IMDB_RE, ' ')

  const tmdb = rest.match(TMDB_RE)
  const tmdbId = tmdb ? tmdb[1] : null
  if (tmdb) rest = rest.replace(TMDB_RE, ' ')

  rest = unseparate(rest)

  const found = findYear(rest)
  const year = found?.year ?? null
  // Everything after the year is about the file, not the film. With no year to
  // split on, the whole name has to be sifted instead.
  let head = found ? rest.slice(0, found.at) : rest
  const tail = found ? rest.slice(found.at + found.length) : ''

  let edition = null
  for (const [label, re] of EDITIONS) {
    if (re.test(head) || re.test(tail)) {
      edition = label
      head = head.replace(re, ' ')
      break
    }
  }

  head = tidy(stripNoise(head))
  if (!found) head = stripReleaseGroup(head)
  head = tidy(head)

  return { title: head, year, edition, imdbId, tmdbId }
}

const sameText = (a, b) => (a ?? '') === (b ?? '')

// Which parts of two parsed names differ.
function compare(a, b) {
  return {
    year: !sameText(a.year, b.year),
    title: a.title !== b.title,
    edition: !sameText(a.edition, b.edition),
    id: !sameText(a.imdbId, b.imdbId) || !sameText(a.tmdbId, b.tmdbId),
  }
}

// The name parser as the shared diff consumes it.
const names = {
  parse: parseMovieFolder,
  compare,
  // The year is what a media server matches on. Two films share a title far
  // more often than anyone expects — there are three called "The Mummy" — so a
  // folder without one is genuinely ambiguous, while a differently-worded
  // title is a matter of taste.
  //
  // `name` is the core's: the folder is called something else and no parsed
  // part says why, which for a film means release noise —
  // "Inception.2010.1080p.BluRay.x264-SPARKS". That is not taste, it is the
  // whole reason the library needs tidying, so it counts as structural here
  // where an audiobook's title rewording does not.
  structural: ['year', 'name'],
  order: ['year', 'edition', 'id', 'title'],
  labels: {
    year: 'year',
    edition: 'edition',
    id: 'provider ID',
    title: 'title',
    // The core's own, said the way a movie library would say it. `name` keeps
    // the core's plain wording: it covers release junk, but also an edition
    // moving from the title into {edition-…}, and "fixes release noise" would
    // be wrong about the second.
    location: 'the shelf it sits on',
  },
}

module.exports = {
  parseMovieFolder, compare, names, isYear,
  VIDEO_EXTENSION_RE, EDITIONS,
}
