// Group items that are the same thing held in more than one place.
//
// The classifier flags duplicates, but flagging was all that happened: both
// copies were given the same proposed destination, so approving them sent two
// moves to one path and preflight rejected both with "another approved move
// targets the same destination". The user was told there was a problem and
// given no way to act on it.
//
// Grouping picks one copy to act on and stands the others down, so a
// duplicate becomes a decision — which copy to keep — rather than a dead end.

import { valueAt } from './fields.mjs'

function normalizeTitle(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

// What identifies an item, when the type is not to hand. Audiobooks, because
// they were the only type when this was written.
const DEFAULT_ID_FIELD = 'asin'
const DEFAULT_FIELDS = ['authors.0', 'title']

// Identity of the *item*, not of the folder. The provider's id is definitive;
// otherwise the fields the type says identify one of its items — an author and
// a title for a book, a title and a year for a film, since a title alone would
// group a remake with its original. Either way it catches the same item filed
// twice under two different folder names.
export function duplicateKey(item, type = null) {
  const idField = type?.idField ?? DEFAULT_ID_FIELD
  const id = item.metadata?.[idField] || item[idField]
  if (id) return `${idField}:${id}`

  const parts = (type?.dupeFields ?? DEFAULT_FIELDS).map(f => normalizeTitle(valueAt(item.metadata, f)))
  if (parts.length === 0 || parts.some(p => !p)) return null
  return `f:${parts.join(':')}`
}

// The diff's own summary flags, as opposed to the components a type names.
const SUMMARY = new Set(['structural', 'cosmetic', 'changed', 'current', 'proposed'])

// How many components a copy would have to change to be correct. The copy
// already closest to where it belongs is the sensible one to keep. Counted
// over whatever components the diff carries, so a type's own vocabulary needs
// no listing here.
function distanceFromCorrect(item) {
  if (!item.diff) return 99
  if (!item.diff.changed) return 0
  return Object.entries(item.diff).filter(([k, v]) => v === true && !SUMMARY.has(k)).length
}

// Deterministic ordering so the same library always suggests the same copy:
// closest to correct first, then the deeper path (more organised), then
// alphabetical.
function rank(a, b) {
  const da = distanceFromCorrect(a)
  const db = distanceFromCorrect(b)
  if (da !== db) return da - db
  const sa = a.relativePath.split(/[\\/]/).length
  const sb = b.relativePath.split(/[\\/]/).length
  if (sa !== sb) return sb - sa
  return a.relativePath.localeCompare(b.relativePath)
}

// Returns a Map of key -> { key, items, suggested } for keys held more than
// once. Books still being looked up are excluded: a pending record has no
// metadata yet and would group everything unresolved together.
export function findDuplicates(items, type = null) {
  const byKey = new Map()
  for (const item of items) {
    if (item.pending) continue
    const key = duplicateKey(item, type)
    if (!key) continue
    const list = byKey.get(key) ?? []
    list.push(item)
    byKey.set(key, list)
  }

  const groups = new Map()
  for (const [key, list] of byKey) {
    if (list.length < 2) continue
    const sorted = [...list].sort(rank)
    groups.set(key, { key, items: sorted, suggested: sorted[0].path })
  }
  return groups
}

// Per-item view of the grouping, for rendering. `chosen` is the user's
// override map of key -> path; anything unset falls back to the suggestion.
export function duplicateInfoFor(item, groups, chosen, type = null) {
  const key = duplicateKey(item, type)
  if (!key) return null
  const group = groups.get(key)
  if (!group) return null
  const keepPath = chosen?.get(key) ?? group.suggested
  return {
    key,
    count: group.items.length,
    isKeeper: item.path === keepPath,
    keepPath,
    others: group.items.filter(b => b.path !== item.path),
  }
}
