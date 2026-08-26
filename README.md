# Snail Wrangler

A calmer home lab starts here.

Snail Wrangler tidies self-hosted media libraries. It scans a library on your NAS, looks each item
up with the relevant metadata provider, and shows you every proposed folder move — cover art,
current path, proposed path, confidence — before anything is touched on disk.

Audiobooks work today, against the same [Audnexus](https://api.audnex.us) API AudioBookshelf uses
internally. Movies, TV and Music are being built on the same machinery; `TODO.md` is the plan.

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

## The safety model

This tool moves folders inside a library you care about, so:

- **Nothing moves without a dry run.** Every proposal is shown, and every item is approved
  individually or through a filter you chose. There is no "just fix everything" button.
- **Files inside a book folder are never touched.** AudioBookshelf re-identifies moved folders by
  hashing their contents; renaming what's inside breaks that. Only the folder itself moves.
- **Preflight re-checks everything** immediately before executing: the source still exists, the
  destination is free, the proposal hasn't gone stale.
- **Every run writes `moves.log`** next to the library — a JSON journal of what moved, from where,
  to where, and when. Undo reads that file, so a batch stays reversible even if you uninstall the
  app or lose its database.

## Running it

```
git clone https://github.com/SnailEngineering/abs-organizer
cd abs-organizer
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
