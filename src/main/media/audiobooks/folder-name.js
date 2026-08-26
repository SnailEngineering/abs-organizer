const { extractAsin, sameAsin, ASIN_BODY } = require('./asin')
const { sameNumber } = require('../../structure')

// How an audiobook folder name is read and compared: `01 - The Way of Kings
// [B003P2WO5E]`. The shared diff knows a path has roles and that the last one
// carries a parsed name; what that name is made of is this file's business.

const NUMBERED_RE = /^(\d+(?:\.\d+)?)\s*-\s*(.*)$/

// Some libraries carry the series position as a bracketed prefix —
// "[01] The Original Adventures of Hank the Cowdog". That is a numbering
// convention, not a broken name, and reading the position out of it means the
// diff reports a folder that needs restyling rather than one that has no
// position at all. Letter-prefixed forms like "[A1]" are left alone: what the
// letter means is anyone's guess, so guessing a number would be worse than
// leaving the prefix in the title where a person can see it.
const BRACKET_NUMBER_RE = /^\[(\d+(?:\.\d+)?)\]\s*(.+)$/
const ASIN_SUFFIX_RE = new RegExp(`\\s*\\[${ASIN_BODY}\\]\\s*$`, 'i')

// Split "01 - The Way of Kings [B003P2WO5E]" into its parts.
function parseBookFolder(name) {
  let rest = String(name ?? '').trim()
  let number = null
  let asin = null
  let bracketPrefixed = false

  const numbered = rest.match(NUMBERED_RE)
  if (numbered) {
    number = numbered[1]
    rest = numbered[2].trim()
  } else {
    const bracketed = rest.match(BRACKET_NUMBER_RE)
    if (bracketed) {
      number = bracketed[1]
      rest = bracketed[2].trim()
      bracketPrefixed = true
    }
  }

  if (ASIN_SUFFIX_RE.test(rest)) {
    asin = extractAsin(rest)
    rest = rest.replace(ASIN_SUFFIX_RE, '').trim()
  }

  return { number, title: rest, asin, bracketPrefixed }
}

// Which parts of two parsed names differ. `padding` is the case where the
// position is the same number written differently — 1 versus 01, or [01]
// versus "01 -" — which is a convention across a series rather than a fix.
function compare(a, b) {
  const samePosition = sameNumber(a.number, b.number)
  return {
    number: !samePosition,
    padding: samePosition &&
      (String(a.number) !== String(b.number) || a.bracketPrefixed !== b.bracketPrefixed),
    asin: !sameAsin(a.asin, b.asin),
    title: a.title !== b.title,
  }
}

// True when a folder name already states its series position, in either the
// target `## - Title` style or the bracketed `[##] Title` style.
function hasSeriesNumber(folderName) {
  return parseBookFolder(folderName).number != null
}

// The name parser as the shared diff consumes it.
const names = {
  parse: parseBookFolder,
  compare,
  // Getting these wrong means the book is in the wrong place or carries the
  // wrong identity; a different title is a matter of taste.
  structural: ['number', 'asin'],
  // The order the reasons for a move are listed in.
  order: ['number', 'asin', 'padding', 'title'],
  labels: {
    number: 'series number',
    asin: 'Audible ID',
    padding: 'number style',
    title: 'title spelling',
  },
}

module.exports = { parseBookFolder, hasSeriesNumber, compare, names }
