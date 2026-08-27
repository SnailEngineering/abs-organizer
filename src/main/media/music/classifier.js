const { mapPool } = require('../../pool')
const { readTags, empty: noTags, NO_TAGS } = require('./tags')
const { parseTrackName } = require('./track')
const { parseAlbumFolder, isLive, isRemaster, isBoxSet } = require('./folder-name')
const { albumKeyOf, artistFolderOf } = require('./detect')

// The single most notable thing about a track, answered from its tags, its
// name and its place. What the provider later disagrees with is an issue, not
// a classification.
//
// Classification for music is an *album*-level question wearing a track's
// clothes. Whether a record is a compilation, a box set or a live album is not
// visible in one track; it is visible in twenty of them sitting in one folder
// agreeing or disagreeing about who they are by. So the tracks are grouped by
// the folder they share before any of them is classified.

// How many tag reads are in flight at once. Local file I/O over a mount that
// may be a NAS: one at a time wastes the round trip, and a hundred at once
// makes the mount the bottleneck instead of the disk. Deliberately not the
// global `concurrency` setting, which is about being polite to a provider's
// rate limit and is quite properly 1.
const TAG_READ_CONCURRENCY = 8

// What a folder full of "Various Artists" is called, in every language of
// tagging convention anyone uses.
const VARIOUS_RE = /^(?:various(?:\s+artists)?|va|v\.?a\.?|compilation|soundtrack|ost|divers?\s+artistes|verschiedene)$/i

const distinct = values => [...new Set(values.filter(Boolean))]

// The one value a group agrees on, or null when it does not agree. An album
// whose tracks name three different album artists has not told us who it is
// by; it has told us it is a compilation.
function agreed(values) {
  const seen = distinct(values)
  return seen.length === 1 ? seen[0] : null
}

// What a folder of tracks amounts to. Everything here is decided once per
// album and copied onto each of its tracks, which is also what makes one
// provider lookup do for all of them.
function summarise(tracks) {
  const tags = tracks.map(t => t.tags ?? NO_TAGS)
  const folderName = tracks[0]?.albumFolder ?? ''
  const parsed = parseAlbumFolder(folderName)

  const taggedAlbumArtist = agreed(tags.map(t => t.albumArtist))
  const trackArtists = distinct(tags.map(t => t.artist))
  const compilationFlag = tags.some(t => t.compilation)

  // Who the record is by. The tags agreeing is the strongest answer; the
  // folder above is the next; and tracks that cannot agree between themselves
  // are what "Various Artists" means.
  let albumArtist = taggedAlbumArtist
  let various = compilationFlag || (albumArtist ? VARIOUS_RE.test(albumArtist) : false)
  if (!albumArtist) {
    if (trackArtists.length === 1) albumArtist = trackArtists[0]
    else if (trackArtists.length >= 3) { albumArtist = 'Various Artists'; various = true }
  }
  if (various) albumArtist = 'Various Artists'
  if (!albumArtist) albumArtist = artistFolderOf(tracks[0]) ?? null

  const discs = tracks.map(t => t.tags?.disc ?? t.folderDisc ?? parseTrackName(t.folderName).disc)
  const discTotal = Math.max(
    1,
    ...tags.map(t => t.discTotal ?? 0),
    ...discs.map(d => d ?? 0),
    tracks.some(t => t.discFolder) ? 2 : 0
  )

  // What the tags call the record, where they agree. Used for the qualities
  // below as well as the name: a folder called "Nevermind" whose tags all say
  // "Nevermind (Remastered)" is a remaster, and the folder is what is wrong.
  const taggedAlbum = agreed(tags.map(t => t.album))

  return {
    albumArtist,
    album: taggedAlbum ?? parsed.album ?? folderName,
    year: agreed(tags.map(t => t.year)) ?? parsed.year ?? null,
    edition: parsed.edition ?? null,
    releaseId: agreed(tags.map(t => t.releaseId)),
    variousArtists: various,
    discTotal,
    multiDisc: discTotal > 1,
    // A box set is a disc folder inside something that says it is a collection
    // rather than a record — the shape is identical to a two-disc album and
    // only the name tells them apart.
    boxSet: isBoxSet(folderName) || tracks.some(t => isBoxSet(t.segments?.[0] ?? '')),
    live: isLive(folderName) || (!!taggedAlbum && isLive(taggedAlbum)),
    remaster: isRemaster(folderName) || (!!taggedAlbum && isRemaster(taggedAlbum)),
    untagged: tags.every(noTags),
    trackCount: tracks.length,
  }
}

// Which track this is: the tags first, then the folder and the file name.
// Never invented — a track with no number cannot be put in order, and putting
// it in the wrong place is worse than leaving it alone.
function numbering(item) {
  const fromName = parseTrackName(item.folderName)
  return {
    track: item.tags?.track ?? fromName.track ?? null,
    disc: item.tags?.disc ?? item.folderDisc ?? fromName.disc ?? null,
    trackTitle: item.tags?.title || fromName.title || '',
  }
}

function classify(item, album) {
  if (item.track == null) return 'unnumbered'
  // Nothing above it names a record: the track is loose in an artist folder,
  // or one level below the root with no album folder of its own.
  if ((item.depth ?? 0) < 2) return 'no_album_folder'
  // How much is known comes before what kind of record it is: an untagged
  // track is placed from its path alone, which is the guess worth flagging.
  if (album.untagged) return 'untagged'
  if (album.boxSet) return 'box_set'
  if (album.multiDisc) return 'multi_disc'
  if (album.variousArtists) return 'various_artists'
  if (album.live) return 'live'
  if (album.remaster) return 'remaster'
  return 'clean'
}

// Read every track's tags, work out what each album is, and label each track.
//
// This is the one `classifyAll` that does real work rather than pattern
// matching, and the one reason the hook is awaited: eighteen thousand file
// reads are the scan, not a step after it.
async function classifyAll(items, { onProgress, isCancelled, concurrency = TAG_READ_CONCURRENCY } = {}) {
  const tagged = await mapPool(items, concurrency, async item => {
    const { tags, error } = await readTags(item.path)
    return { ...item, tags, tagError: error }
  }, {
    onProgress: (done, total) => onProgress?.({ phase: 'tags', done, total }),
    isCancelled,
  })

  const groups = new Map()
  for (const item of tagged) {
    const key = albumKeyOf(item)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }

  const albums = new Map()
  for (const [key, tracks] of groups) albums.set(key, summarise(tracks))

  return tagged.map(item => {
    const albumKey = albumKeyOf(item)
    const album = albums.get(albumKey)
    const placed = { ...item, albumKey, album, ...numbering(item) }
    return { ...placed, classification: classify(placed, album) }
  })
}

module.exports = {
  classifyAll, classify, summarise, numbering, agreed,
  VARIOUS_RE, TAG_READ_CONCURRENCY,
}
