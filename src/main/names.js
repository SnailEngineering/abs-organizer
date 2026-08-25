// Clean an author name into something fit to be a folder.
//
// Audible contributor strings are not curated for this purpose. Real records
// carry role annotations ("Stephen Mitchell - translator"), academic titles,
// and parentheticals that the catalog itself has truncated mid-phrase —
// "Diane Wood Middlebrook (Professor of English" is a genuine response. Left
// alone each of those becomes a directory name, and every book by that author
// lands in a differently-spelled folder.

// Roles that describe someone's involvement rather than naming them.
// 'author' is deliberately absent: as a bare trailing word it is far more
// likely to be part of a real name than a role annotation, and stripping it
// turned "Some Author - translator" into "Some".
const ROLE_WORDS = [
  'translator', 'translated by', 'editor', 'edited by', 'contributor',
  'narrator', 'read by', 'foreword', 'afterword', 'introduction',
  'illustrator', 'adapter', 'adapted by', 'compiler',
]

// Post-nominal letters and honorifics that are not part of the name.
const TITLE_RE = /,?\s*\b(?:ph\.?\s?d\.?|m\.?d\.?|d\.?phil\.?|m\.?a\.?|m\.?b\.?a\.?|esq\.?|r\.?n\.?|d\.?d\.?s\.?)\b\.?/gi

// Generational suffixes must survive the "Last, First" flip below.
const SUFFIX_RE = /^(?:jr|sr|ii|iii|iv|v)\.?$/i

const ROLE_RE = new RegExp(
  String.raw`[\s,;/|-]*\(?\s*\b(?:${ROLE_WORDS.join('|')})\b\s*\)?\s*$`,
  'i'
)

function stripParentheticals(s) {
  // Complete groups first, then a group the source truncated before its
  // closing bracket — the trailing case is the one that reaches disk.
  return s
    .replace(/\s*\([^)]*\)/g, ' ')
    .replace(/\s*\([^)]*$/, ' ')
    .replace(/\s*\[[^\]]*\]/g, ' ')
}

// "Sanderson, Brandon" -> "Brandon Sanderson". Only for a single comma with
// plain name text either side, so "Martin, George R. R." flips but
// "Smith, Jr." and "King, Stephen, PhD" (already stripped) do not.
function flipInverted(s) {
  const parts = s.split(',')
  if (parts.length !== 2) return s
  const [last, first] = parts.map(p => p.trim())
  if (!last || !first) return s
  if (SUFFIX_RE.test(first)) return s
  if (/\s{2,}/.test(first)) return s
  // A comma-separated list of two people is not an inverted single name.
  if (first.split(/\s+/).length > 3) return s
  return `${first} ${last}`
}

function cleanAuthorName(input) {
  if (input == null) return ''
  let s = String(input)

  s = s.replace(TITLE_RE, ' ')
  s = stripParentheticals(s)

  // Roles can be appended more than once ("X - translator, editor").
  let previous
  do {
    previous = s
    s = s.replace(ROLE_RE, '')
  } while (s !== previous)

  // Trailing dots are left alone: they belong to initials and to "Jr.".
  s = s
    .replace(/\s+/g, ' ')
    .replace(/[\s,;:\-]+$/, '')
    .replace(/^[\s,;:.\-]+/, '')
    .trim()

  const cleaned = flipInverted(s).replace(/\s+/g, ' ').trim()

  // Never let tidying erase the name outright — an unrecognised shape is
  // better rendered verbatim than as an empty folder.
  return cleaned || String(input).replace(/\s+/g, ' ').trim()
}

function cleanAuthorNames(names) {
  const seen = new Set()
  const out = []
  for (const raw of names ?? []) {
    const cleaned = cleanAuthorName(raw)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
  }
  return out
}

module.exports = { cleanAuthorName, cleanAuthorNames }
