# Snail Wrangler

A calmer home lab starts here.

Snail Wrangler tidies self-hosted media libraries. It scans a library on your NAS, looks each item
up with the relevant metadata provider, and shows you every proposed folder move — cover art,
current path, proposed path, confidence — before anything is touched on disk.

Audiobooks work today, against the same [Audnexus](https://api.audnex.us) API AudioBookshelf uses
internally, and Movies and TV work against TMDB. Music is being built on the same machinery;
`TODO.md` is the plan.

## Why it exists

An audiobook library that grew over years is a museum of every tool that ever wrote to it: old
Audible exports with run-together names and an `_ep6` suffix, a flat `Books/` folder with no author
subfolders, series with no numbers, the same book in two places. Snail Wrangler finds those,
proposes a consistent layout, and lets you approve it item by item.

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

None of these layouts is fixed. They are patterns you can change in the library's settings,
previewed against real items before you save.

## The safety model

This tool moves folders inside a library you care about, so:

- **Nothing moves without a dry run.** Every proposal is shown, and every item is approved
  individually or through a filter you chose. There is no "just fix everything" button.
- **Files inside a book folder are never touched.** AudioBookshelf re-identifies moved folders by
  hashing their contents; renaming what's inside breaks that. Only the folder itself moves. This is
  not a setting you can turn on for an audiobook library, and it is not a default waiting to be
  flipped — it is refused twice over, once before a batch is planned and once inside the code that
  does the renaming.
- **Renaming files is opt-in, per media type and per library.** One job needs it: a film sitting
  loose in a movie library, which cannot be filed without moving the file. That is off until you
  switch it on, and when you do, the film's subtitles, `.nfo` and artwork move and are renamed with
  it — all of them or none of them, because a film renamed away from its subtitles is worse than one
  left alone.
- **Preflight re-checks everything** immediately before executing: the source still exists, the
  destination is free, the proposal hasn't gone stale.
- **Every run writes `moves.log`** next to the library — a JSON journal of what moved, from where,
  to where, and when. Undo reads that file, so a batch stays reversible even if you uninstall the
  app or lose its database. A film and its subtitles are recorded as one operation and come back as
  one.

## Running it

```
git clone https://github.com/SnailEngineering/snail-wrangler
cd snail-wrangler
npm install
npm start
```

Needs Node 22 or newer. There are no native modules and no build step beyond `npm install` —
SQLite comes built into Electron 44's Node runtime.

```
npm test        # node --test
npm run dist    # packaged app for macOS / Windows / Linux
```

## License

MIT
