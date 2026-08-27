const { sameNumber } = require('../../structure')

// Reading a track's file name.
//
// This is the fallback, not the first answer — the tags inside the file come
// first. It matters anyway for two reasons: an untagged rip has nothing else,
// and the *proposed* name is parsed by this same function so the diff can say
// which part of a name a move would actually correct.
//
// Every ripper ever written numbers a track differently, and a library that
// has been going for twenty years has all of them in it.

// "1-01 Come Together", "1.01 - Come Together" — the disc and the track, the
// way every multi-disc rip writes them. The lookahead keeps "2001" from
// reading as disc 2, track 001.
const DISC_TRACK_RE = /^(\d{1,2})[-._](\d{1,3})(?!\d)/
// "01 - Come Together", "01. Come Together", "1 Come Together".
const TRACK_RE = /^(\d{1,3})(?!\d)/
// "A1 - Come Together". A vinyl side letter *is* a disc: sides A and B are one
// record, C and D the next, which is how a double LP is numbered.
const SIDE_RE = /^([A-H])(\d{1,2})(?!\d)/i
// "Track 07", "Track_07" — a rip that never got a title from anywhere.
const BARE_TRACK_RE = /^track[\s._-]*(\d{1,3})(?!\d)/i
// "The Beatles - 01 - Come Together". The number is real but the artist is in
// front of it, so it is only looked for once nothing has matched at the start
// — and only with a separator either side, or every "Blink 182" would be a
// track number.
const EMBEDDED_TRACK_RE = /^.+?\s[-–—]\s(\d{1,3})\s[-–—]\s(?=\S)/

// What sits between the number and the title. A single hyphen is the usual
// one; a bare space is common too, and a closing bracket turns up in "(01)".
const SEPARATOR_RE = /^[\s._\-–—)\]]+/

// Underscores stand in for spaces almost everywhere, and dots do when they
// clearly outnumber the spaces — the same test the video types make, for the
// same reason: converting unconditionally takes "S.W.A.T." and "R.E.M." apart.
function unseparate(s) {
  const spaces = (s.match(/ /g) ?? []).length
  const dots = (s.match(/\./g) ?? []).length
  let out = s.includes('_') ? s.replace(/_/g, ' ') : s
  if (dots > spaces + 1) out = out.replace(/\./g, ' ')
  return out.replace(/\s+/g, ' ').trim()
}

const EXTENSION_RE = /\.[A-Za-z0-9]{2,5}$/

function stripExtension(name) {
  return String(name ?? '').replace(EXTENSION_RE, '')
}

const sideToDisc = letter => Math.floor((letter.toUpperCase().charCodeAt(0) - 65) / 2) + 1

// `{ disc, track, title }` from a file name, with nulls where the name says
// nothing. It never guesses a number: a track that says which one it is is
// placed, and one that does not is reported instead.
function parseTrackName(name) {
  const raw = stripExtension(name)
  let rest = unseparate(raw)

  let disc = null
  let track = null

  let m = rest.match(BARE_TRACK_RE)
  if (m) {
    track = Number(m[1])
    rest = rest.slice(m[0].length)
  } else if ((m = rest.match(DISC_TRACK_RE))) {
    disc = Number(m[1])
    track = Number(m[2])
    rest = rest.slice(m[0].length)
  } else if ((m = rest.match(SIDE_RE))) {
    disc = sideToDisc(m[1])
    track = Number(m[2])
    rest = rest.slice(m[0].length)
  } else if ((m = rest.match(TRACK_RE))) {
    track = Number(m[1])
    rest = rest.slice(m[0].length)
  } else if ((m = rest.match(EMBEDDED_TRACK_RE))) {
    track = Number(m[1])
    rest = rest.slice(m[0].length)
  }

  const title = rest.replace(SEPARATOR_RE, '').trim()

  return {
    disc,
    track,
    // "Track 07" leaves nothing behind, and an empty title is the honest
    // answer: the name says which track this is and nothing about what it is.
    title,
  }
}

// --- how two track names compare -----------------------------------------

// These keys are deliberately not `album` or `albumArtist`: those are the path
// *roles* — the folders — and the diff keeps both sets in one object, where a
// name part sharing a role's name would silently overwrite it.
function compare(a, b) {
  return {
    discNumber: !sameNumber(a.disc, b.disc),
    trackNumber: !sameNumber(a.track, b.track),
    trackTitle: (a.title ?? '') !== (b.title ?? ''),
  }
}

const names = {
  parse: parseTrackName,
  compare,
  // Getting the number wrong plays the record in the wrong order, which is the
  // one thing a music library is for. The title is structural too, for the
  // same reason an episode title is: a server reads the tags, but a person
  // reads the filenames, and "Track 07.mp3" tells them nothing at all.
  structural: ['discNumber', 'trackNumber', 'trackTitle', 'name'],
  order: ['discNumber', 'trackNumber', 'trackTitle'],
  labels: {
    discNumber: 'disc number',
    trackNumber: 'track number',
    trackTitle: 'track title',
    // The core's own two, said the way a music library would say them.
    location: 'the artist or album folder',
    name: 'how the file is named',
  },
}

module.exports = {
  parseTrackName, compare, names, unseparate, stripExtension, sideToDisc,
  DISC_TRACK_RE, TRACK_RE, SIDE_RE, BARE_TRACK_RE, EMBEDDED_TRACK_RE,
}
