const path = require('path')
const { getJson, rateLimiter } = require('../../http')
const { similarity, sharesPrefix, round } = require('../../match')
const { render } = require('../../templates')
const { complete: tagsComplete, identifiesAlbum } = require('./tags')
const { parseTrackName } = require('./track')
const { TOKENS, DEFAULT_PATTERN } = require('./layout')

// Identifying a record, in two stages.
//
// Stage one is the tags, and for a well-kept library it is the only stage
// there is: whatever ripped the disc wrote the artist, the album, the number
// and the title into the file, and a library that has all four needs nothing
// from anybody. That is the inversion this media type is built on, and it is
// also what makes a music scan finish — eighteen thousand tracks at one
// request per second would be five hours.
//
// Stage two is MusicBrainz, asked only about what the tags left unsaid, and
// asked once per *album*: a hundred-track box set is one search and one
// lookup, not two hundred of either.

const BASE_URL = 'https://musicbrainz.org/ws/2'
// Cover Art Archive serves by release id, so a cover costs no request of its
// own — the URL is derivable the moment the release is known.
const COVER_BASE = 'https://coverartarchive.org/release'

// MusicBrainz's rate limit is one request a second for anonymous clients, and
// their policy is explicit that exceeding it gets the client blocked. The
// contactable User-Agent `http.js` sends is the other half of that policy.
const REQUEST_INTERVAL_MS = 1100

// An album's title plus its artist is a much stronger signal than a title
// alone — there is one "Abbey Road" by The Beatles, and a dozen albums called
// "Greatest Hits" by nobody in particular.
const MIN_AUTO_MATCH_SCORE = 0.62

const throttle = rateLimiter(REQUEST_INTERVAL_MS)

const yearOf = date => (/^(\d{4})/.exec(date ?? '') ?? [])[1] ?? null

function url(pathname, params = {}) {
  const query = new URLSearchParams({ fmt: 'json', ...params })
  return `${BASE_URL}${pathname}?${query}`
}

// Lucene, which is what the search endpoint speaks. A quote inside a term
// would end it early and the rest would be read as syntax.
const term = s => `"${String(s ?? '').replace(/["\\]/g, ' ').trim()}"`

const coverFor = releaseId => (releaseId ? `${COVER_BASE}/${releaseId}/front-250` : null)

// --- the release ----------------------------------------------------------

function creditName(credit) {
  if (!Array.isArray(credit) || credit.length === 0) return null
  // "Artist feat. Other" arrives as several credits with the joining words
  // between them, and the record is filed under the whole phrase.
  return credit.map(c => `${c.name ?? c.artist?.name ?? ''}${c.joinphrase ?? ''}`).join('').trim() || null
}

// One release, in the shape everything downstream reads. `media` is
// MusicBrainz's word for the discs; each carries its own track list.
function normalizeRelease(release) {
  const media = release.media ?? []
  return {
    releaseId: release.id ?? null,
    releaseGroupId: release['release-group']?.id ?? null,
    album: release.title ?? '',
    albumArtist: creditName(release['artist-credit']) ?? null,
    year: yearOf(release.date ?? release['release-group']?.['first-release-date']),
    // Which pressing this is — "Deluxe Edition", "2019 Remaster". Kept for the
    // same reason a film's edition is: a library may hold two of them and they
    // cannot both propose the same folder.
    edition: release.disambiguation || null,
    discTotal: media.length || 1,
    trackTotal: media.reduce((n, m) => n + (m['track-count'] ?? 0), 0) || null,
    coverUrl: coverFor(release.id),
    discs: media.map(m => ({
      disc: m.position ?? 1,
      tracks: (m.tracks ?? []).map(t => ({
        track: t.position ?? Number(t.number) ?? null,
        title: t.title ?? t.recording?.title ?? '',
        artist: creditName(t['artist-credit']) ?? creditName(t.recording?.['artist-credit']) ?? null,
        recordingId: t.recording?.id ?? null,
      })),
    })),
  }
}

function scoreRelease(album, albumArtist, candidate) {
  let titleScore = similarity(album, candidate.album)
  if (titleScore < 1 && sharesPrefix(album, candidate.album)) titleScore = Math.max(titleScore, 0.85)

  if (!albumArtist || !candidate.albumArtist) return round(titleScore * 0.9)

  const artistScore = similarity(albumArtist, candidate.albumArtist)
  // The artist agreeing is the strongest corroboration a record has. It
  // disagreeing is only a penalty, not a refusal: an album folder filed under
  // the wrong artist is one of the things this tool is pointed at.
  if (artistScore >= 0.7) return round(Math.min(1, titleScore * 0.75 + 0.25))
  return round(titleScore * 0.7)
}

async function lookupRelease(releaseId) {
  if (!releaseId) return { release: null, error: null }
  await throttle()
  const res = await getJson(url(`/release/${encodeURIComponent(releaseId)}`, {
    inc: 'recordings+artist-credits+release-groups',
  }), { throttle })
  if (res.notFound) return { release: null, error: null, notFound: true }
  if (res.error) return { release: null, error: res.error }
  return { release: normalizeRelease(res.data), error: null }
}

// The record a folder of tracks is, resolved once and cached under the album
// and artist that found it. Every track of that album is then named without
// another request.
async function findRelease(album, albumArtist, cache) {
  if (!album) return { release: null, score: 0, error: null }

  const cached = cache?.getBySearch(album, albumArtist)
  if (cached?.metadata) {
    return {
      release: cached.metadata, score: cached.matchScore ?? 1, error: null, fromCache: true,
      stale: cached.stale ? { releaseId: cached.metadata.releaseId, album, albumArtist: albumArtist ?? null } : null,
    }
  }
  if (cached?.notFound) return { release: null, score: cached.matchScore ?? 0, error: null, fromCache: true }

  await throttle()
  const query = albumArtist
    ? `release:${term(album)} AND artist:${term(albumArtist)}`
    : `release:${term(album)}`
  const res = await getJson(url('/release/', { query, limit: '5' }), { throttle })
  if (res.error) return { release: null, score: 0, error: res.error }

  const ranked = (res.data?.releases ?? [])
    .map(normalizeRelease)
    .map(c => ({ ...c, matchScore: scoreRelease(album, albumArtist, c) }))
    .sort((a, b) => b.matchScore - a.matchScore)
  const best = ranked[0]

  if (!best || best.matchScore < MIN_AUTO_MATCH_SCORE) {
    cache?.setBySearch(album, albumArtist, { metadata: null, notFound: true, matchScore: best?.matchScore ?? 0 })
    return { release: null, score: best?.matchScore ?? 0, error: null }
  }

  // A search result carries no track list, and a track cannot be named without
  // one. One more request, against an id now known.
  const { matchScore, ...found } = best
  const { release } = await lookupRelease(found.releaseId)
  const resolved = release ?? found
  cache?.setBySearch(album, albumArtist, { metadata: resolved, matchScore })
  cache?.setById(resolved.releaseId, { metadata: resolved, matchScore })
  return { release: resolved, score: matchScore, error: null }
}

// A release id written into the file by Picard is the whole answer: nothing
// has to be searched for, only fetched.
async function releaseById(releaseId, cache) {
  const cached = cache?.getById(releaseId)
  if (cached?.metadata) {
    return { release: cached.metadata, score: 1, error: null, fromCache: true, stale: cached.stale ? { releaseId } : null }
  }
  if (cached?.notFound) return { release: null, score: 0, error: null, fromCache: true }

  const { release, error, notFound } = await lookupRelease(releaseId)
  if (error) return { release: null, score: 0, error }
  if (notFound || !release) {
    cache?.setById(releaseId, { metadata: null, notFound: true, reason: 'no such release' })
    return { release: null, score: 0, error: null }
  }
  cache?.setById(releaseId, { metadata: release, matchScore: 1 })
  return { release, score: 1, error: null }
}

// --- placing one track ----------------------------------------------------

// Which track of the release this file is. The number is believed where there
// is one — it came from the tags or from the file's own name — and the title
// is only used to find a track when there is no number at all, which is the
// one case where guessing beats giving up.
function placeTrack(item, release) {
  const discs = release.discs ?? []
  if (discs.length === 0) return null

  const disc = item.disc ?? (discs.length === 1 ? discs[0].disc : null)
  const onDisc = disc != null ? discs.find(d => d.disc === disc) : null

  if (item.track != null) {
    const found = (onDisc ?? discs[0])?.tracks.find(t => t.track === item.track)
    return found ? { disc: (onDisc ?? discs[0]).disc, ...found } : null
  }

  const title = item.trackTitle || parseTrackName(item.folderName).title
  if (!title) return null
  for (const d of onDisc ? [onDisc] : discs) {
    const found = d.tracks.find(t => similarity(title, t.title) >= 0.85)
    if (found) return { disc: d.disc, ...found }
  }
  return null
}

const trackIdOf = (releaseId, disc, track) => `${releaseId}-d${disc ?? 1}t${track}`

// How this track is referred to in one token — "04", or "2-04" on a record
// with more than one disc. The review card shows it beside the title, where a
// disc and a track as separate fields would read as two unrelated numbers.
function slugFor(disc, discTotal, track) {
  if (track == null) return ''
  const n = String(track).padStart(2, '0')
  return (discTotal ?? 1) > 1 ? `${disc ?? 1}-${n}` : n
}

function fromRelease(item, release, placed) {
  return {
    trackId: trackIdOf(release.releaseId, placed.disc, placed.track),
    slug: slugFor(placed.disc, release.discTotal, placed.track),
    releaseId: release.releaseId,
    releaseGroupId: release.releaseGroupId ?? null,
    albumArtist: release.albumArtist ?? item.album?.albumArtist ?? null,
    album: release.album,
    year: release.year ?? item.album?.year ?? null,
    edition: release.edition ?? item.album?.edition ?? null,
    disc: placed.disc ?? 1,
    discTotal: release.discTotal ?? 1,
    track: placed.track,
    trackTotal: release.trackTotal ?? null,
    title: placed.title ?? '',
    artist: placed.artist ?? release.albumArtist ?? null,
    coverUrl: release.coverUrl ?? null,
    source: 'musicbrainz',
  }
}

// Everything the tags already said, in the same shape the provider's answer
// takes. No request is made and none is needed.
function fromTags(item) {
  const tags = item.tags ?? {}
  const album = item.album ?? {}
  const disc = item.disc ?? tags.disc ?? 1
  const track = item.track ?? tags.track
  const discTotal = album.discTotal ?? tags.discTotal ?? 1
  return {
    trackId: tags.releaseId ? trackIdOf(tags.releaseId, disc, track) : null,
    slug: slugFor(disc, discTotal, track),
    releaseId: tags.releaseId ?? null,
    releaseGroupId: tags.releaseGroupId ?? null,
    albumArtist: album.albumArtist ?? tags.albumArtist ?? tags.artist ?? null,
    album: album.album ?? tags.album ?? '',
    year: album.year ?? tags.year ?? null,
    edition: album.edition ?? null,
    disc,
    discTotal,
    track,
    trackTotal: tags.trackTotal ?? null,
    title: item.trackTitle || tags.title || '',
    artist: tags.artist ?? album.albumArtist ?? null,
    coverUrl: coverFor(tags.releaseId),
    source: 'tags',
  }
}

// Returns { metadata, error, fromCache, matchScore }.
//
// `fromCache` is the caller's word for "this cost no request", which is what a
// tag-derived answer is: the file was read during the scan and nothing was
// asked of anybody.
async function fetchMetadata(item, cache = null, _options = {}) {
  // Stage one. A track that knows which album it is on, who it is by, which
  // number it is and what it is called needs nothing from a provider.
  if (tagsComplete(item.tags) && item.track != null) {
    return { metadata: fromTags(item), error: null, fromCache: true, matchScore: 1 }
  }

  // Stage two, and only for what the tags left unsaid.
  const album = item.album ?? {}
  const releaseId = item.tags?.releaseId ?? album.releaseId ?? null

  const found = releaseId
    ? await releaseById(releaseId, cache)
    : (identifiesAlbum(item.tags) || album.album
      ? await findRelease(album.album, album.albumArtist, cache)
      : { release: null, score: 0, error: null })

  if (found.error) return { metadata: null, error: found.error, fromCache: false, matchScore: 0 }

  // A record served past its age, named the way `refresh` takes it: by its
  // release id, and by the album and artist that found it when a search did.
  // The track's own id is neither, which is why `externalIdOf` will not do.
  const stale = found.stale ? { stale: true, refresh: [found.stale] } : {}

  if (!found.release) {
    // Nothing matched, but the tags may still say enough to file the track.
    // Half an answer beats none: a track that knows its number and its title
    // can be named even if no database has heard of the record.
    return item.track != null && (album.album || item.tags?.album)
      ? { metadata: fromTags(item), error: null, fromCache: true, matchScore: found.score ?? 0 }
      : { metadata: null, error: null, fromCache: !!found.fromCache, matchScore: found.score ?? 0 }
  }

  const placed = placeTrack(item, found.release)
  if (!placed) {
    // The record was found but this file is not on it — a track numbered past
    // the end of the disc, or a bonus track the pressing does not have.
    // Reported rather than filed under a title it does not have.
    return item.track != null
      ? { metadata: fromTags(item), error: null, fromCache: true, matchScore: (found.score ?? 0) * 0.5, ...stale }
      : { metadata: null, error: null, fromCache: !!found.fromCache, matchScore: found.score ?? 0 }
  }

  return {
    metadata: fromRelease(item, found.release, placed),
    error: null,
    fromCache: !!found.fromCache,
    matchScore: found.score ?? 0,
    ...stale,
  }
}

// Fetch again a record `fetchMetadata` reported stale, and write it back under
// every key it was read from. Written under the release's own album and
// artist instead, a search the folder's tags spelt differently would stay
// stale for good.
async function refresh(target, cache) {
  const releaseId = typeof target === 'string' ? target : target?.releaseId
  if (!releaseId) return false
  const { release } = await lookupRelease(releaseId)
  if (!release) return false
  cache?.setById(releaseId, { metadata: release, matchScore: 1 })
  if (target.album) {
    const previous = cache?.getBySearch(target.album, target.albumArtist)
    cache?.setBySearch(target.album, target.albumArtist, { metadata: release, matchScore: previous?.matchScore ?? 1 })
  }
  return true
}

// --- the edit drawer ------------------------------------------------------

async function searchAlbums(album, artist) {
  if (!album) return { results: [], error: null }
  await throttle()
  const query = artist ? `release:${term(album)} AND artist:${term(artist)}` : `release:${term(album)}`
  const res = await getJson(url('/release/', { query, limit: '10' }), { throttle })
  if (res.error) return { results: [], error: res.error }

  const results = (res.data?.releases ?? [])
    .map(normalizeRelease)
    .map(c => ({ ...c, title: c.album, matchScore: scoreRelease(album, artist, c) }))
    .sort((a, b) => b.matchScore - a.matchScore)
  return { results, error: null }
}

async function fetchOneById(id) {
  const { release, error } = await lookupRelease(id)
  return release ? { metadata: { ...release, title: release.album }, error } : { metadata: null, error }
}

// --- the proposal ---------------------------------------------------------

function layoutValues(metadata, item, { keepTitle } = {}) {
  return {
    albumArtist: metadata.albumArtist ?? null,
    artist: metadata.artist ?? metadata.albumArtist ?? null,
    album: metadata.album || null,
    year: metadata.year ?? null,
    edition: metadata.edition ?? null,
    // Written only where the record has more than one, which is what keeps a
    // single-disc album's tracks from all being called "1-01".
    disc: (metadata.discTotal ?? 1) > 1 ? (metadata.disc ?? 1) : null,
    track: metadata.track ?? item?.track ?? null,
    title: keepTitle || metadata.title || null,
  }
}

function scoreConfidence(item, metadata, matchScore) {
  // The tags said all of it and they were written by whatever ripped the disc.
  if (metadata.source === 'tags' && item.tags?.releaseId) return 1
  if (metadata.source === 'tags') return 0.9
  if (typeof matchScore === 'number' && matchScore > 0) return Math.max(0, Math.min(1, matchScore))
  return 0.4
}

function buildProposal(item, metadata, libraryRoot, options = {}) {
  const pattern = options.pattern || DEFAULT_PATTERN
  const segments = render(pattern, layoutValues(metadata, item, options), { tokens: TOKENS })

  // The last segment is the track's name; the file keeps its own extension.
  if (segments.length > 0) {
    segments[segments.length - 1] += path.extname(item.folderName ?? '')
  }

  const proposedPath = [libraryRoot, ...segments].join(path.sep)
  return {
    ...item,
    metadata,
    proposedPath,
    confidence: scoreConfidence(item, metadata, options.matchScore),
    changed: proposedPath !== item.path,
  }
}

module.exports = {
  fetchMetadata, buildProposal, layoutValues, fromTags, fromRelease,
  normalizeRelease, creditName, scoreRelease, findRelease, releaseById, slugFor,
  lookupRelease, placeTrack, searchAlbums, fetchOneById, refresh, trackIdOf, coverFor, term,
  MIN_AUTO_MATCH_SCORE, REQUEST_INTERVAL_MS, COVER_BASE, BASE_URL,
}
