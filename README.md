# Snail Wrangler

A calmer home lab starts here.

Snail Wrangler tidies self-hosted media libraries. It scans a library on your NAS, looks each item
up with the relevant metadata provider, and shows you every proposed move — cover art, current
path, proposed path, confidence — before anything is touched on disk.

Four media types ship today, all on the same machinery: Audiobooks and Movies and TV against
[Audnexus](https://api.audnex.us) (the API AudioBookshelf uses internally) and TMDB, Music against
your files' own tags first and [MusicBrainz](https://musicbrainz.org) for whatever they leave
unsaid.

## Why it exists

A library that grew over years is a museum of every tool that ever wrote to it: old Audible exports
with run-together names and an `_ep6` suffix, a flat `Books/` folder with no author subfolders,
series with no numbers, the same book in two places. Snail Wrangler finds those, proposes a
consistent layout, and lets you approve it item by item.

For audiobooks that layout is:

```
Brandon Sanderson/
  The Stormlight Archive/
    1 - The Way of Kings [B003P2WO5E]/
    2 - Words of Radiance [B00IWLBIWG]/
  Warbreaker [B003EZYDBO]/
```

Movies have the same problem in a different shape — `Inception.2010.1080p.BluRay.x264-SPARKS`, a
genre folder Plex never asked for, two cuts of one film colliding — and the same layout is:

```
Inception (2010)/
Blade Runner (1982) {edition-Final Cut}/
```

Television is the same idea one level deeper, and the episode is a file rather than a folder:

```
The Last of Us/
  Season 01/
    The Last of Us - S01E03 - Long, Long Time.mkv
```

Music inverts the whole problem: the file already knows its artist, album, track number and title —
tags written once by whatever ripped the disc, untouched by twenty years of copying between drives
that mangled the path. So Snail Wrangler reads those tags during the scan and only asks MusicBrainz
about what they leave unsaid, which is also the only way a library of eighteen thousand tracks ever
finishes:

```
Brian Eno/
  1977 - Before and After Science/
    01 - No One Receives.flac
    02 - Backwater.flac
```

None of these layouts is fixed. They are patterns you can change in the library's settings,
previewed against real items before you save.

## The safety model

This tool moves folders and files inside a library you care about, so:

- **Nothing moves without a dry run.** Every proposal is shown, and every item is approved
  individually or through a filter you chose. There is no "just fix everything" button.
- **Files inside an audiobook folder are never touched.** AudioBookshelf re-identifies moved folders
  by hashing their contents; renaming what's inside breaks that. Only the folder itself moves. This
  is not a setting you can turn on for an audiobook library, and it is not a default waiting to be
  flipped — it is refused twice over, once before a batch is planned and once inside the code that
  does the renaming.
- **Renaming files is opt-in, per media type.** Audiobooks never does it. Movies does it for one
  job: a film sitting loose in a library, which cannot be filed without moving the file — off until
  you switch it on, and when you do, the film's subtitles, `.nfo` and artwork are renamed with it,
  all of them or none of them, because a film renamed away from its subtitles is worse than one left
  alone. TV and Music do it because an episode and a track *are* files — moving one both files it and
  corrects the show/season or artist/album folders around it, and any folder left empty by that is
  pruned.
- **Preflight re-checks everything** immediately before executing: the source still exists, the
  destination is free, the proposal hasn't gone stale.

### How undo works

Every run writes to `moves.log`, a plain JSON file next to the library, appended to and never
rewritten in place — so a crash mid-run can't erase what already happened. It's the portable,
authoritative record of every move: what moved, from where, to where, when, and (for a file move
with sidecars) which other renames belong to it as one group. Removing a library from Snail Wrangler
only forgets its scans; `moves.log` stays on disk next to the library, so past moves can still be
undone long after the app has stopped tracking that library at all.

The History screen reads that log to undo a batch, or one grouped move, at a time. Undo puts a file
back with the rest of its group or not at all — a film is never left with its video in one place and
its subtitles in another — and if undoing a move recreates a folder the original move had emptied,
that folder comes back too.

## Running it

```
git clone https://github.com/SnailEngineering/snail-wrangler
cd snail-wrangler
npm install
npm start
```

Needs Node 22.13 or newer (for `npm test`; the app itself runs on Electron's own Node). There are
no native modules and no build step beyond `npm install` — SQLite comes built into Electron 44's
Node runtime. If `npm start` says Electron's binary isn't installed, npm skipped its install
script; `node node_modules/electron/install.js` fetches it.

There is no auto-update. A new version is installed by hand, the same way as the first: pull and
`npm install` from a clone, or download the new release. Your libraries, scans and history live in
the app's data folder and in `moves.log` beside each library, so they carry across.

```
npm test        # node --test
npm run dist    # packaged app for macOS / Windows / Linux
```

## License

MIT
