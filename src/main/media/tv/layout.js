// What a television library's folder layout is made of.
//
// `{episode}` is not padded here. One file can hold two episodes and has to be
// named for both — "S01E01-E02" — which a single padded number cannot say, so
// the type renders that token itself and the engine substitutes it whole.

const TOKENS = [
  { id: 'show', label: 'Show', help: 'The series title as the provider spells it', fallback: 'Unknown Show' },
  { id: 'year', label: 'Year', help: 'Year the show first aired' },
  { id: 'season', label: 'Season', help: 'Season number — 00 is specials' },
  { id: 'episode', label: 'Episode', help: 'E01, or E01-E02 for a file holding two' },
  { id: 'title', label: 'Episode title', help: 'Empty where the provider has none' },
]

const TEMPLATES = [
  {
    id: 'simple',
    label: 'Show / Season 01 / Show - S01E01 - Title',
    help: 'What both Plex and Jellyfin read, without repeating the year on every file.',
    pattern: '{show}/Season {season:02}/{show} - S{season:02}{episode}{ - {title}}',
  },
  {
    id: 'plex',
    label: 'Show (Year) / Season 01 / Show (Year) - S01E01 - Title',
    help: "Plex's own documented shape. The year tells two shows of one name apart.",
    pattern: '{show}{ ({year})}/Season {season:02}/{show}{ ({year})} - S{season:02}{episode}{ - {title}}',
  },
  {
    id: 'jellyfin',
    label: 'Show (Year) / Season 01 / Show - S01E01 - Title',
    help: 'The year on the show folder only, which is what Jellyfin matches on.',
    pattern: '{show}{ ({year})}/Season {season:02}/{show} - S{season:02}{episode}{ - {title}}',
  },
]

const DEFAULT_PATTERN = TEMPLATES[0].pattern

module.exports = { TOKENS, TEMPLATES, DEFAULT_PATTERN }
