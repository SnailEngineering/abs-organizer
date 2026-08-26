// Music. Phase 9 fills this in, and it is last because it is the hardest: tags
// read from the files themselves are a more reliable signal than the path,
// which inverts the assumption every other type is built on. Until then the
// entry only describes itself.
module.exports = {
  id: 'music',
  label: 'Music',
  kind: 'Plex · Jellyfin',
  service: 'Album & artist cleanup',
  status: 'coming-soon',
  unit: 'Tracks',
  metric: { id: 'albums', label: 'Albums' },
  provider: 'musicbrainz',
  icon: '<path d="M30 9v25.5a6.5 6.5 0 1 1-4-6V14l13-3v20.5a6.5 6.5 0 1 1-4-6V9.8L30 11Z"/>',

  settings: [],

  roles: [
    { id: 'albumArtist', label: 'artist folder' },
    { id: 'album', label: 'album folder' },
  ],

  capabilities: { moves: 'folder', renamesFiles: false },
  templates: [],
}
