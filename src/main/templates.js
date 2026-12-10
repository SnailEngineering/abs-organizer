const { sanitizeSegment } = require('./paths')

// The layout engine. A pattern like
//
//   {author}/{series?}/{position:02 - }{title}{ [asin]}
//
// becomes the path segments one item would live at. Nothing here knows what an
// author is: a media type declares which tokens it has and supplies their
// values, so the same engine lays out a book, a movie or an episode.
//
// What a pattern can say:
//
//   {token}        substitute the token's value
//   {token:02}     ...zero-padded to two digits, when it is a whole number
//   {token?}       ...and drop this whole path segment when it is empty
//   { [token]}     literal text inside the braces belongs to the token and
//                  goes with it — no ASIN means no stranded " []" either
//   {Disc {n}: }   the same thing written explicitly, for when the literal
//                  text has letters in it and would otherwise read as a token
//
// `/` is a directory boundary and the only character with meaning outside a
// group; everything else outside braces is literal.

class TemplateError extends Error {}

// A token written inside a group's braces: `{Disc {disc}: }`.
const NESTED = /\{\s*([A-Za-z][A-Za-z0-9_]*)\s*(?::(\d+))?\s*(\?)?\s*\}/
// A bare token with literal text either side: `{ [asin]}`.
const BARE = /([A-Za-z][A-Za-z0-9_]*)(?::(\d+))?(\?)?/

function parseGroup(inner) {
  const nested = inner.match(NESTED)
  const m = nested ?? inner.match(BARE)
  if (!m) throw new TemplateError(`{${inner}} names no token`)
  return {
    name: m[1],
    pad: m[2] ? Number(m[2]) : 0,
    optional: !!m[3],
    prefix: inner.slice(0, m.index),
    suffix: inner.slice(m.index + m[0].length),
  }
}

// One path segment as a list of literals and groups. Braces nest one level so
// a group can name its token explicitly.
function parseSegment(text) {
  const nodes = []
  let literal = ''
  let i = 0

  while (i < text.length) {
    if (text[i] !== '{') {
      literal += text[i++]
      continue
    }
    let depth = 0
    let j = i
    for (; j < text.length; j++) {
      if (text[j] === '{') depth++
      else if (text[j] === '}' && --depth === 0) break
    }
    if (j >= text.length) throw new TemplateError('a { is never closed')
    if (literal) { nodes.push({ literal }); literal = '' }
    nodes.push(parseGroup(text.slice(i + 1, j)))
    i = j + 1
  }
  if (literal) nodes.push({ literal })
  return nodes
}

// Patterns are parsed once and rendered per item, which on a large library is
// thousands of times.
const cache = new Map()

function parse(pattern) {
  const key = String(pattern ?? '')
  if (!cache.has(key)) {
    // The settings screen validates a custom pattern on every keystroke, so
    // this is bounded rather than left to grow one entry per character typed.
    if (cache.size > 200) cache.clear()
    cache.set(key, key.split('/').filter(s => s.trim()).map(parseSegment))
  }
  return cache.get(key)
}

// A value on its way into a folder name. Sanitized here, *before* assembly, as
// well as after: a title ending in "..." loses its dots as a name in its own
// right, which it would not if it were only checked once it had an ASIN
// suffix behind it.
function formatValue(raw, { pad, fallback }) {
  let s = sanitizeSegment(raw == null ? '' : String(raw))
  if (!s && fallback) s = sanitizeSegment(fallback)
  if (!s) return ''
  // Only whole numbers pad. A position of 2.5 is written as it is, never
  // "02.5", and a value that is not a number at all is left alone.
  return pad && /^\d+$/.test(s) ? s.padStart(pad, '0') : s
}

// The path segments an item would live at, relative to the library root. The
// caller joins them, so the engine never has to know what a separator is on
// this platform.
function render(pattern, values = {}, { tokens = [] } = {}) {
  const declared = new Map(tokens.map(t => [t.id, t]))
  const out = []

  for (const nodes of parse(pattern)) {
    let text = ''
    let drop = false

    for (const node of nodes) {
      if (node.literal !== undefined) { text += node.literal; continue }
      const value = formatValue(values[node.name], {
        pad: node.pad,
        fallback: declared.get(node.name)?.fallback,
      })
      // An empty token takes its own literal text with it, and — if it is
      // marked optional — the segment it sits in. That is what keeps a
      // standalone book out of an empty series folder.
      if (!value) {
        if (node.optional) drop = true
        continue
      }
      text += node.prefix + value + node.suffix
    }

    if (drop) continue
    // A segment with nothing optional in it that still comes out empty is a
    // folder the pattern promised and the item cannot fill. Dropping it would
    // shift everything below up a level — `{author}/{asin}` for a book with no
    // ASIN proposes the book *as* its author's folder — so it is refused.
    const segmentText = sanitizeSegment(text)
    if (!segmentText) {
      throw new TemplateError('The layout leaves this item without a name for one of its folders.')
    }
    // The assembled name is sanitized as a whole too. An ASIN or a position
    // arrives raw from metadata or from a hand-typed override, and a separator
    // in either would otherwise turn one folder name into a directory path and
    // silently file the item somewhere else.
    out.push(segmentText)
  }

  return out
}

// Whether a pattern is fit to be saved, with a reason a person can act on when
// it is not. Every custom layout goes through here before it reaches a library.
function validate(pattern, tokens = []) {
  const fail = error => ({ ok: false, error })
  if (!String(pattern ?? '').trim()) return fail('A layout needs a pattern.')

  let parsed
  try {
    parsed = parse(pattern)
  } catch (err) {
    if (!(err instanceof TemplateError)) throw err
    return fail(err.message)
  }

  if (parsed.length === 0) return fail('A layout needs at least one folder.')

  const used = parsed.flat().filter(n => n.name)
  if (used.length === 0) {
    return fail('A layout with no tokens would give every item the same folder name.')
  }

  const known = new Set(tokens.map(t => t.id))
  const unknown = [...new Set(used.map(n => n.name).filter(n => !known.has(n)))]
  if (unknown.length > 0) {
    return fail(`No such token: ${unknown.map(n => `{${n}}`).join(', ')}`)
  }

  // The last segment is the item's own folder, and it is the one that has to
  // tell two items apart. A pattern whose final segment is only containers and
  // literals would file every book of a series under one name.
  const last = parsed[parsed.length - 1]
  if (!last.some(n => n.name)) return fail('The last folder needs a token to name the item by.')
  // `?` drops its whole segment, and the last segment is the item itself: an
  // item with that token empty would have no name and land in its parent.
  if (last.some(n => n.optional)) {
    return fail('The last folder is the item itself, so it cannot be optional — drop the ? there.')
  }

  return { ok: true, error: null }
}

module.exports = { render, validate, parse, TemplateError }
