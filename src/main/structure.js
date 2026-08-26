const path = require('path')
const { extractAsin, sameAsin, ASIN_BODY } = require('./media/audiobooks/asin')

// Compare a book's current location against its proposed one component by
// component, so the app can tell a structural fix from cosmetic drift.
//
// This matters because metadata is fetched for every book, clean ones
// included, and Audnexus/Audible titles routinely carry a subtitle the folder
// omits ("Oathbringer" vs "Oathbringer: Book Three of the Stormlight
// Archive"). Without this distinction a correctly-filed library produces
// hundreds of proposals that move nothing into a better shape and only
// rewrite the title text.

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

// Numbers compare by value, not by text, so "1" and "01" are the same
// position and only differ in padding.
function sameNumber(a, b) {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  const x = parseFloat(a)
  const y = parseFloat(b)
  if (Number.isNaN(x) || Number.isNaN(y)) return String(a) === String(b)
  return x === y
}

// Break a library-relative path into the roles this app cares about.
// The last segment is always the book folder; what precedes it is author,
// or author and series.
function describeLocation(relativePath) {
  const segments = String(relativePath ?? '').split(path.sep).filter(Boolean)
  const folderName = segments[segments.length - 1] ?? ''
  return {
    author: segments.length >= 2 ? segments[0] : null,
    series: segments.length >= 3 ? segments[1] : null,
    folderName,
    ...parseBookFolder(folderName),
  }
}

// Returns which components differ, plus two summary flags:
//   structural — the book is in the wrong place, or its number/ASIN is wrong
//   cosmetic   — everything is in the right place and only the title text
//                differs, i.e. renaming would not improve the organisation
function diffLocation(currentRelative, proposedRelative) {
  const a = describeLocation(currentRelative)
  const b = describeLocation(proposedRelative)

  const parts = {
    author: a.author !== b.author,
    series: a.series !== b.series,
    number: !sameNumber(a.number, b.number),
    padding: sameNumber(a.number, b.number) &&
      (String(a.number) !== String(b.number) || a.bracketPrefixed !== b.bracketPrefixed),
    asin: !sameAsin(a.asin, b.asin),
    title: a.title !== b.title,
  }

  const structural = parts.author || parts.series || parts.number || parts.asin
  const any = structural || parts.title || parts.padding

  return {
    ...parts,
    structural,
    cosmetic: any && !structural,
    changed: any,
    current: a,
    proposed: b,
  }
}

// Human-readable list of what a move would actually correct.
function describeDiff(diff) {
  const out = []
  if (diff.author) out.push('author folder')
  if (diff.series) out.push('series folder')
  if (diff.number) out.push('series number')
  if (diff.asin) out.push('Audible ID')
  if (diff.padding) out.push('number style')
  if (diff.title) out.push('title spelling')
  return out
}

// True when a folder name already states its series position, in either the
// target `## - Title` style or the bracketed `[##] Title` style.
function hasSeriesNumber(folderName) {
  return parseBookFolder(folderName).number != null
}

module.exports = {
  parseBookFolder, describeLocation, diffLocation, describeDiff, sameNumber, hasSeriesNumber,
}
