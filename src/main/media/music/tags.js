// What a track says about itself.
//
// Every other media type in this app reads a folder name, because a folder
// name is the only thing there is. A track is different: whatever ripped it
// wrote the artist, the album, the number and the title *inside the file*, and
// that is almost always more reliable than the path — the path is what has
// been mangled by twenty years of copying between drives. So tags are read
// first and the provider is asked only about what they leave unsaid.
//
// `music-metadata` is ESM-only and this process is CommonJS, so it arrives
// through a dynamic import. Imported once and remembered: a library of
// eighteen thousand tracks must not resolve the module eighteen thousand
// times, and the first `await` of a settled promise is free.

let _module = null

function library() {
  if (!_module) _module = import('music-metadata')
  return _module
}

// Let a test — or a future replacement for the parser — supply its own reader
// without the rest of the type knowing which one it got.
function useLibrary(mod) {
  _module = mod ? Promise.resolve(mod) : null
}

const text = v => {
  const s = String(v ?? '').trim()
  return s || null
}

// A number as a tag actually arrives: "7", 7, "07", "7/12", or nothing.
function num(v) {
  if (v == null || v === '') return null
  const n = Number(String(v).split('/')[0])
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null
}

// The four digits at the front of whatever passes for a date. Tags carry
// "1969", "1969-09-26" and "26/09/1969" with equal confidence.
function yearOf(date, year) {
  if (Number.isFinite(year) && year > 0) return String(year)
  const m = /(\d{4})/.exec(String(date ?? ''))
  return m ? m[1] : null
}

// A MusicBrainz release id written into the file by Picard. When it is there
// the album is already identified and nothing has to be searched for at all.
function mbid(v) {
  const s = Array.isArray(v) ? v[0] : v
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s ?? ''))
    ? String(s).toLowerCase()
    : null
}

// Everything downstream reads this shape and never `music-metadata`'s own, so
// swapping the parser is one function.
function normalizeTags(common = {}, format = {}) {
  const artists = (common.artists ?? []).map(text).filter(Boolean)
  return {
    title: text(common.title),
    artist: text(common.artist) ?? artists[0] ?? null,
    artists,
    albumArtist: text(common.albumartist),
    album: text(common.album),
    year: yearOf(common.date, common.year),
    date: text(common.date),
    track: num(common.track?.no),
    trackTotal: num(common.track?.of),
    disc: num(common.disk?.no),
    discTotal: num(common.disk?.of),
    // iTunes' "part of a compilation" flag. The one tag that says a folder of
    // twenty different artists is one album rather than a dumping ground.
    compilation: common.compilation === true,
    genre: (common.genre ?? []).map(text).filter(Boolean),
    releaseId: mbid(common.musicbrainz_albumid),
    releaseGroupId: mbid(common.musicbrainz_releasegroupid),
    recordingId: mbid(common.musicbrainz_recordingid),
    artistId: mbid(common.musicbrainz_albumartistid ?? common.musicbrainz_artistid),
    codec: text(format.codec) ?? text(format.container),
    lossless: format.lossless === true,
  }
}

// Enough to file the track without asking anyone: which album it is on, who it
// is by, and which track it is. A title alone is not enough — a track with no
// number cannot be put in order.
function complete(tags) {
  return !!(tags?.album && (tags.albumArtist || tags.artist) && tags.track != null && tags.title)
}

// Enough to identify the *album*, which is a lower bar: the provider can fill
// in a missing track title, but not which record this is.
function identifiesAlbum(tags) {
  return !!(tags?.releaseId || (tags?.album && (tags.albumArtist || tags.artist)))
}

// Nothing written into the file at all. Everything then has to come from the
// path, which is the assumption the other media types start from and the worst
// case here.
function empty(tags) {
  return !tags || (!tags.title && !tags.album && !tags.artist && !tags.albumArtist && tags.track == null)
}

const NO_TAGS = normalizeTags({}, {})

// The tags worth keeping once the scan is over.
//
// Everything above is read from the file and used while the library is being
// classified; only some of it is ever wanted again. What a rebuild needs is
// what identifies the record and the track on it — the genre, the codec, the
// separate artist list and the full date are read, used and dropped. Over
// eighteen thousand tracks the difference is megabytes of the same words.
const KEPT = [
  'releaseId', 'releaseGroupId', 'album', 'albumArtist', 'artist',
  'title', 'track', 'trackTotal', 'disc', 'discTotal', 'year',
]

function compactTags(tags) {
  if (!tags) return null
  const out = {}
  for (const key of KEPT) {
    if (tags[key] != null) out[key] = tags[key]
  }
  return out
}

// Read one file. Never throws: a truncated download, a permissions problem or
// a file that is not really audio all come back as an error beside empty tags,
// and the caller carries on with the path.
async function readTags(filePath) {
  try {
    const { parseFile } = await library()
    const parsed = await parseFile(filePath, { duration: false, skipCovers: true })
    return { tags: normalizeTags(parsed.common, parsed.format), error: null }
  } catch (err) {
    return { tags: { ...NO_TAGS }, error: err?.message ?? 'unreadable' }
  }
}

module.exports = {
  readTags, normalizeTags, complete, identifiesAlbum, empty, useLibrary,
  compactTags, yearOf, NO_TAGS, KEPT,
}
