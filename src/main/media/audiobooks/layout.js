// What an audiobook library's folder layout is made of: the tokens a pattern
// can use, and the presets a library can be pointed at.
//
// Kept apart from `audnexus.js` so the type's declaration and the proposal
// builder can both read it without requiring each other.
//
// Note the position group is written `{position:02 - }`, not `{position:02} - `.
// The separator belongs to the number: a standalone book has no position, and
// "- Warbreaker [B003EZYDBO]" would be a worse name than the one it replaced.
// Literal text inside a group goes with its token, which is exactly the rule
// that makes ` [asin]` disappear for a book with no ASIN.

const TOKENS = [
  { id: 'author', label: 'Author', help: 'First-listed author, "First Last"', fallback: 'Unknown Author' },
  { id: 'series', label: 'Series', help: 'Empty for a standalone book' },
  { id: 'position', label: 'Position', help: 'Number in the series' },
  { id: 'title', label: 'Title', help: 'Short title, without the subtitle', fallback: 'Unknown Title' },
  { id: 'asin', label: 'Audible ID', help: 'The ASIN, when one is known' },
]

const TEMPLATES = [
  {
    id: 'default',
    label: 'Author / Series / 01 - Title [ASIN]',
    help: 'What AudioBookshelf reads best. The ID keeps re-identification exact.',
    pattern: '{author}/{series?}/{position:02 - }{title}{ [asin]}',
  },
  {
    id: 'no-id',
    label: 'Author / Series / 01 - Title',
    help: 'The same shape without the ASIN suffix, for libraries that keep names clean.',
    pattern: '{author}/{series?}/{position:02 - }{title}',
  },
  {
    id: 'flat',
    label: 'Author / Title [ASIN]',
    help: 'No series folders — every book sits directly under its author.',
    pattern: '{author}/{title}{ [asin]}',
  },
]

const DEFAULT_PATTERN = TEMPLATES[0].pattern

module.exports = { TOKENS, TEMPLATES, DEFAULT_PATTERN }
