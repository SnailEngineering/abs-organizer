// TV shows. Phase 8 fills this in: a three-level show / season / episode
// hierarchy on `item.parent_item_id`, episode parsing, and season-folder
// normalisation. Until then the entry only describes itself.
module.exports = {
  id: 'tv',
  label: 'TV shows',
  kind: 'Plex · Jellyfin',
  service: 'Shows, seasons & episodes',
  status: 'coming-soon',
  unit: 'Shows',
  metric: { id: 'episodes', label: 'Episodes' },
  provider: 'tmdb',
  icon: '<path d="M8 14h32v22H8zM16 8l5 6m11-6-5 6M18 41h12"/>',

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
    { id: 'show', label: 'show folder' },
    { id: 'season', label: 'season folder' },
    { id: 'episode', label: 'episode' },
  ],

  // TV is the first type that has to rename files, which Phase 7 builds and
  // guards. Declared false until that lands.
  capabilities: { moves: 'folder', renamesFiles: false },
  templates: [],
}
