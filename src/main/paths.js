// Sanitize a single filesystem path segment. Replaces path separators and
// OS-illegal characters with safe equivalents so metadata from Audnexus
// (titles like "Oathbringer: Book Three", series like "AC/DC") can't escape
// the intended directory or fail on Windows.

const ILLEGAL_REPLACEMENTS = [
  [/[/\\]/g, '-'],         // path separators
  [/:/g, ' -'],            // colons → " -" (reads naturally in titles)
  [/\|/g, '-'],            // pipes
  [/[<>"*?]/g, ''],        // strip the rest of Windows-illegal set
  [/[\x00-\x1f]/g, ''],    // control chars
]

const RESERVED_WIN_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

function sanitizeSegment(input) {
  if (input == null) return ''
  let s = String(input)
  for (const [re, sub] of ILLEGAL_REPLACEMENTS) s = s.replace(re, sub)
  s = s.replace(/\s+/g, ' ').trim()
  s = s.replace(/[. ]+$/, '')           // trailing dots/spaces break Windows
  s = s.replace(/^\.+/, '')             // leading dots create hidden dirs on unix
  const upper = s.toUpperCase().replace(/\.[^.]*$/, '')
  if (RESERVED_WIN_NAMES.has(upper)) s = `_${s}`
  return s
}

// True if `child` is inside `root` (or equal to it). Both should be absolute.
function isInsideRoot(child, root) {
  const path = require('path')
  const rel = path.relative(root, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

module.exports = { sanitizeSegment, isInsideRoot }
