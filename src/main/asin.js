// Audible IDs come in two shapes, and both are real.
//
// Most are the familiar B-prefixed form (B003EZYDBO), but titles from
// publishers who supply an ISBN use a ten-digit numeric ID instead
// (1478948000 is Billion Dollar Whale, and Audnexus resolves it). Libation
// writes whichever one the title actually carries, so a pattern that insists
// on the leading B throws away the ID on a correctly-named folder — the app
// then reports "Missing Audible ID", falls back to a title search that can
// land on a different edition, and proposes renaming a folder that was right.

const ASIN_BODY = '(?:B[A-Z0-9]{9}|\\d{9}[\\dX])'

// A bracketed ID anywhere in a folder name. Ten characters exactly, so the
// `[01] Title` and `[A1] Title` series-numbering conventions are not mistaken
// for IDs.
const BRACKETED_ASIN_RE = new RegExp(`\\[(${ASIN_BODY})\\]`, 'i')
const BARE_ASIN_RE = new RegExp(`^${ASIN_BODY}$`, 'i')

// Normalised to upper case so a lower-case ID in a folder name is recognised
// without also becoming a case-only rename proposal.
function extractAsin(name) {
  const match = String(name ?? '').match(BRACKETED_ASIN_RE)
  return match ? match[1].toUpperCase() : null
}

function isAsin(value) {
  return BARE_ASIN_RE.test(String(value ?? '').trim())
}

function normalizeAsin(value) {
  const s = String(value ?? '').trim()
  return isAsin(s) ? s.toUpperCase() : (s || null)
}

// Case-insensitive, so `[b003ezydbo]` and `[B003EZYDBO]` are the same ID.
// Proposing a case-only rename is churn, and on a case-insensitive filesystem
// preflight would reject it as an existing destination anyway.
function sameAsin(a, b) {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  return String(a).toUpperCase() === String(b).toUpperCase()
}

module.exports = { extractAsin, isAsin, normalizeAsin, sameAsin, BRACKETED_ASIN_RE, ASIN_BODY }
