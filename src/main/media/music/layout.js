// What a music library's folder layout is made of.
//
// Three segments, one per path role plus the track's own name: the artist
// folder, the album folder, and the file. A track's move corrects all three at
// once, which is how the artist and album folders get their names right
// without ever being moved themselves.

const TOKENS = [
  { id: 'albumArtist', label: 'Album artist', help: 'Who the record is by — "Various Artists" for a compilation', fallback: 'Unknown Artist' },
  { id: 'artist', label: 'Track artist', help: 'Who this track is by, which differs from the album artist on a compilation' },
  { id: 'album', label: 'Album', help: 'The record, as the tags or the provider spell it', fallback: 'Unknown Album' },
  { id: 'year', label: 'Year', help: 'Year the record came out' },
  { id: 'edition', label: 'Edition', help: 'Deluxe, Remaster — which pressing this is' },
  { id: 'disc', label: 'Disc', help: 'Written only when the record has more than one' },
  { id: 'track', label: 'Track', help: 'Position on the disc' },
  { id: 'title', label: 'Track title', help: 'Empty where nothing knows it' },
]

// Every preset writes its punctuation *inside* the braces, so a record with no
// year gets no stranded " - ", a single-disc album no stranded "-", and a track
// nothing knows the name of is called "03" rather than "03 - ". That is
// the same rule an audiobook's `{position:02 - }` needed, and the reason it
// exists: literal text inside a group belongs to its token and vanishes with
// it.
const TEMPLATES = [
  {
    id: 'artist-year-album',
    label: 'Artist / 1969 - Album / 01 - Title',
    help: 'The year in front of the album, so an artist folder reads in order.',
    pattern: '{albumArtist}/{{year} - }{album}{ [{edition}]}/{{disc}-}{track:02}{ - {title}}',
  },
  {
    id: 'plex',
    label: 'Artist / Album (1969) / 01 - Title',
    help: "Plex's own documented shape, with the year in brackets after the album.",
    pattern: '{albumArtist}/{album}{ ({year})}{ [{edition}]}/{{disc}-}{track:02}{ - {title}}',
  },
  {
    id: 'artist-album',
    label: 'Artist / Album / 01 - Title',
    help: 'No year anywhere. Simplest, and ambiguous for an artist who re-recorded a record.',
    pattern: '{albumArtist}/{album}{ [{edition}]}/{{disc}-}{track:02}{ - {title}}',
  },
]

const DEFAULT_PATTERN = TEMPLATES[0].pattern

module.exports = { TOKENS, TEMPLATES, DEFAULT_PATTERN }
