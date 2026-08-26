# Snail Wrangler design sprint

## Review files

- `snail-wrangler-home.html` — populated library home, dark mode
- `snail-wrangler-home-light.html` — populated library home, light mode
- `music-library.html` / `music-library-light.html` — Music review screen
- `movies-library.html` / `movies-library-light.html` — Movies review screen
- `tv-library.html` / `tv-library-light.html` — TV shows review screen

All numbers, paths, and proposed fixes are mock data. The files are standalone review artifacts: they have no IPC bridge, file scanning, directory selection, or persisted settings.

`icon-options/index.html` contains four generated Snail Wrangler app-icon directions for review.

## Prototype direction

The landing screen turns the existing focused utility into a small suite of media organizers without pretending every future feature is ready. It retains the project’s dark surfaces, compact controls, muted supporting text, and purple accent, but gives the opening state more product identity and breathing room.

The intended hierarchy is:

1. Brand and promise: Snail Wrangler makes self-hosted media easier to keep tidy.
2. A prominent Add library action: pick a media type, then choose its root folder.
3. Large saved-library cards: a library can surface its root path, scan status, last scan, item count, and issue count before the user opens it.
4. The existing audiobook flow remains the first real destination and keeps its dry-run, approval, and move-history safeguards.

## First-round questions

- Does “Snail Wrangler” feel playful enough while still trustworthy around NAS files?
- Should the app lead with generic categories (Audiobooks, Music, Movies & TV), or integration names (AudioBookshelf, Plex, Jellyfin)?
- Should every library have its own display name, separate from its media type and root directory?
- Which four card metrics earn their place before the first scan: status, last scan, item count, issues, or something else?
- For movies and TV, should Plex and Jellyfin be one shared organizer or separate library settings?

## Mock boundaries

The mock files do not import or modify the Electron app. Any visible action is presentational only; no file action or setting change is performed.
