const path = require('path')
const musicbrainz = require('./musicbrainz')
const detect = require('./detect')
const classifier = require('./classifier')
const { names, parseTrackName } = require('./track')
const { computeIssues } = require('./issues')
const { compactTags } = require('./tags')
const { FILTERS } = require('./filters')
const { TOKENS, TEMPLATES } = require('./layout')
const { diffLocation } = require('../../structure')
const { compact } = require('../../match')

// The music media type.
//
// A track is a *file*, like an episode: the artist and album folders above it
// are containers whose names a track's own move corrects, and the executor
// prunes the ones it empties. This is the third type to declare
// `renamesFiles`, which is why Phase 7 came before it.
//
// What makes music different from everything else here is where the truth
// lives. An audiobook folder's name is the only signal there is; a track
// carries its artist, album, number and title *inside the file*, written there
// once by whatever ripped the disc, and untouched by the twenty years of
// copying between drives that mangled the path. So the tags are read during
// the scan and MusicBrainz is asked only about what they leave unsaid — which
// is also the only way a library of eighteen thousand tracks ever finishes.

// What an item rebuilt from its row needs to know about the record it is on.
// The rest of the summary — whether it is live, a box set, a compilation — is
// already settled into the item's classification and its issues.
const albumFor = album => ({
  albumArtist: album.albumArtist ?? null,
  album: album.album ?? null,
  year: album.year ?? null,
  edition: album.edition ?? null,
  discTotal: album.discTotal ?? 1,
  ...(album.releaseId ? { releaseId: album.releaseId } : {}),
})

const music = {
  id: 'music',
  label: 'Music',
  kind: 'Plex · Jellyfin',
  service: 'Tags & MusicBrainz',
  status: 'ready',
  unit: 'Tracks',
  metric: { id: 'cachedLookups', label: 'Cached lookups' },
  provider: 'musicbrainz',
  idLabel: 'Release',
  idField: 'releaseId',
  icon: '<path d="M30 9v25.5a6.5 6.5 0 1 1-4-6V14l13-3v20.5a6.5 6.5 0 1 1-4-6V9.8L30 11Z"/>',

  // MusicBrainz asks for a contactable User-Agent rather than a key, and
  // `http.js` sends one. There is nothing for the user to configure.
  settings: [],

  // Three levels, and the track is the last of them — a file, not a folder. A
  // multi-disc set's disc folder is deliberately *not* a role: both media
  // servers read "2-04" from one album folder, so the disc travels in the file
  // name and the disc folder is flattened away by the move.
  roles: [
    { id: 'albumArtist', label: 'artist folder' },
    { id: 'album', label: 'album folder' },
    { id: 'track', label: 'track file' },
  ],
  names,

  card: {
    placeholder: '🎵',
    // The track's own title reads as the heading, with its number beside it
    // and the record it is on underneath.
    title: 'title',
    pill: 'slug',
    byline: 'album',
  },

  editFields: [
    { id: 'albumArtist', label: 'Album artist', required: true },
    { id: 'album', label: 'Album', required: true },
    { id: 'year', label: 'Year', placeholder: '(none)', pattern: '^\\d{4}$', patternHelp: 'Four digits, e.g. 1969' },
    { id: 'disc', label: 'Disc', placeholder: '(single disc)', pattern: '^\\d{1,2}$', patternHelp: 'A number, e.g. 2' },
    { id: 'track', label: 'Track', pattern: '^\\d{1,3}$', patternHelp: 'A number, e.g. 1' },
    { id: 'title', label: 'Track title', placeholder: '(none)' },
    { id: 'edition', label: 'Edition', placeholder: '(none)' },
    {
      id: 'releaseId',
      label: 'MusicBrainz release ID',
      placeholder: '(none)',
      pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
      patternHelp: 'A UUID, e.g. 1b022e01-4da6-387b-8658-8678046e4cef',
    },
  ],
  // A record is searched for by its title, narrowed by who it is by.
  searchWith: 'albumArtist',

  // Two tracks are the same track only if they are the same number of the same
  // record. Two pressings of one album genuinely are two things.
  dupeFields: ['albumArtist', 'album', 'disc', 'track'],
  searchFields: ['albumArtist', 'album', 'title', 'artist'],
  // What the search box says it looks through, in the words of the card.
  searchHint: 'artist, album, track',

  capabilities: {
    // A track is a file, and moving one renames it. Declared, and enforced in
    // preflight and again in the executor.
    moves: 'file',
    renamesFiles: true,
  },

  // Approvable one at a time, never swept up by a bulk action, and left out of
  // the bulk counts so "Select safe fixes (5)" never turns out to mean three.
  //
  // An untagged track is placed from its path alone — a guess dressed as an
  // answer. A box set's disc folders are a shape somebody chose on purpose,
  // and flattening six of them into one folder is not a tidy-up.
  neverBulk: ['untagged', 'box_set'],

  filters: FILTERS,
  templates: TEMPLATES,
  tokens: TOKENS,

  // --- behaviour ----------------------------------------------------------

  detectItem: detect.detectItem,
  looksLikeItemFolder: detect.looksLikeItemFolder,
  filesIn: detect.filesIn,
  fieldsFromName: detect.fieldsFromName,

  identityOf: item => (item.metadata?.trackId ?? null),
  externalIdOf: metadata => metadata?.trackId ?? null,

  // Everything the scan worked out that has no column of its own. The tags are
  // the important part: they were read from the file during the scan, and an
  // item rebuilt from its row without them would fall back to the file name —
  // which for this type is the weakest signal there is.
  extraFor: item => ({
    ...(item.tags ? { tags: compactTags(item.tags) } : {}),
    ...(item.tagError ? { tagError: item.tagError } : {}),
    // The album summary is the same object for every track on the record, so
    // only the part a rebuild reads is written twenty times over.
    ...(item.album ? { album: albumFor(item.album) } : {}),
    ...(item.albumKey ? { albumKey: item.albumKey } : {}),
    ...(item.albumFolder ? { albumFolder: item.albumFolder } : {}),
    ...(item.discFolder ? { discFolder: item.discFolder } : {}),
    ...(item.folderDisc != null ? { folderDisc: item.folderDisc } : {}),
    ...(item.disc != null ? { disc: item.disc } : {}),
    ...(item.track != null ? { track: item.track } : {}),
    ...(item.trackTitle ? { trackTitle: item.trackTitle } : {}),
    ...(item.sidecars?.length ? { sidecars: item.sidecars } : {}),
  }),

  classifyAll: classifier.classifyAll,
  // Nothing a track's classification reads lies outside its own top-level
  // folder: a record is grouped by the folder holding it, and no record spans
  // two artists' folders. So a partial scan classifies only what it walked
  // rather than re-reading the tags of every track in the library.
  classifiesLocally: true,
  computeIssues,

  identify: (item, cache, options) => musicbrainz.fetchMetadata(item, cache, options),
  search: (title, narrow, _options) => musicbrainz.searchAlbums(title, narrow),
  fetchById: (id, _options) => musicbrainz.fetchOneById(id),

  async refreshById(id, cache) {
    const { metadata } = await musicbrainz.fetchOneById(id)
    if (metadata) {
      cache.setById(id, { metadata, matchScore: 1 })
      cache.setBySearch(metadata.album, metadata.albumArtist, { metadata, matchScore: 1 })
      return true
    }
    return false
  },

  // Where this track would go, and how that differs from where it is.
  //
  // A file already carrying the track's own title keeps it: MusicBrainz and a
  // tagger disagree about punctuation, brackets and the odd featured artist,
  // and churning a correct name into a differently-punctuated one fixes
  // nothing and touches every file on the record.
  propose(item, metadata, root, { matchScore, pattern } = {}) {
    const build = options => {
      const proposal = musicbrainz.buildProposal(item, metadata, root, { matchScore, pattern, ...options })
      const proposedRelativePath = path.relative(root, proposal.proposedPath)
      return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, music) }
    }

    const first = build()
    if (!first.diff.trackTitle) return first

    const current = parseTrackName(item.folderName).title
    return current && compact(current) === compact(metadata.title)
      ? build({ keepTitle: current })
      : first
  },

  mergeOverrides(item, overrides = {}) {
    const current = item.metadata ?? {}
    const album = item.album ?? {}
    const blank = value => (value === '' ? null : value)
    const asNumber = value => {
      const n = Number(value)
      return Number.isInteger(n) && n > 0 ? n : null
    }

    const disc = overrides.disc !== undefined
      ? asNumber(overrides.disc)
      : (current.disc ?? item.disc ?? null)
    const track = overrides.track !== undefined
      ? asNumber(overrides.track)
      : (current.track ?? item.track ?? null)
    const releaseId = overrides.releaseId !== undefined
      ? blank(overrides.releaseId)
      : (current.releaseId ?? null)

    const discTotal = disc != null && disc > 1 ? Math.max(disc, current.discTotal ?? 1) : (current.discTotal ?? 1)

    return {
      trackId: releaseId && track != null ? musicbrainz.trackIdOf(releaseId, disc, track) : (current.trackId ?? null),
      slug: musicbrainz.slugFor(disc, discTotal, track),
      releaseId,
      releaseGroupId: current.releaseGroupId ?? null,
      albumArtist: overrides.albumArtist ?? current.albumArtist ?? album.albumArtist ?? '',
      album: overrides.album ?? current.album ?? album.album ?? '',
      year: overrides.year !== undefined ? blank(overrides.year) : (current.year ?? album.year ?? null),
      edition: overrides.edition !== undefined ? blank(overrides.edition) : (current.edition ?? null),
      disc,
      // Naming a disc by hand says the record has more than one, so the layout
      // writes it into every track's name.
      discTotal,
      track,
      trackTotal: current.trackTotal ?? null,
      title: overrides.title !== undefined ? (overrides.title || '') : (current.title ?? item.trackTitle ?? ''),
      artist: current.artist ?? null,
      coverUrl: current.coverUrl ?? musicbrainz.coverFor(releaseId),
      source: current.source ?? 'tags',
    }
  },

  rebuild(item, metadata, root, { pattern } = {}) {
    const proposal = musicbrainz.buildProposal(item, metadata, root, { pattern })
    const proposedRelativePath = path.relative(root, proposal.proposedPath)
    return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, music) }
  },
}

module.exports = music
