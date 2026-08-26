// Movies. Phase 6 fills this in: a TMDB provider, a folder-name parser for
// titles, years and release-group noise, and `detectItem` for "a folder holding
// video files is a movie". Until then the entry describes itself and nothing
// else, which is enough for the home screen to offer it as coming soon and for
// the scan guard to refuse it.
module.exports = {
  id: 'movies',
  label: 'Movies',
  kind: 'Plex · Jellyfin',
  service: 'Titles, years & editions',
  status: 'coming-soon',
  unit: 'Movies',
  metric: { id: 'duplicates', label: 'Duplicates' },
  provider: 'tmdb',
  icon: '<path d="M9 12h30v25H9zM9 20h30M17 12l-3 8m11-8-3 8m11-8-3 8"/>',

  settings: [
    {
      id: 'tmdbApiKey',
      label: 'TMDB API key',
      type: 'password',
      credential: true,
      help: 'TMDB answers nothing without one. A key is free from themoviedb.org.',
    },
  ],

  roles: [
    { id: 'movie', label: 'movie folder' },
  ],

  capabilities: { moves: 'folder', renamesFiles: false },
  templates: [],
}
