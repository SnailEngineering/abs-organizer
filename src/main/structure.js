const path = require('path')

// Compare an item's current location against its proposed one, component by
// component, so the app can tell a structural fix from cosmetic drift.
//
// This matters because metadata is fetched for every item, correctly-filed
// ones included, and provider titles routinely carry a subtitle the folder
// omits ("Oathbringer" vs "Oathbringer: Book Three of the Stormlight
// Archive"). Without this distinction a tidy library produces hundreds of
// proposals that move nothing into a better shape and only rewrite text.
//
// Nothing here knows what a path segment means. A media type names its roles —
// audiobooks are author / series / book, TV will be show / season / episode —
// and supplies the parser and comparer for the last one, which is the only
// segment whose *name* carries structure.

// Numbers compare by value, not by text, so "1" and "01" are the same
// position and only differ in padding. Shared because every type that numbers
// anything needs it.
function sameNumber(a, b) {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  const x = parseFloat(a)
  const y = parseFloat(b)
  if (Number.isNaN(x) || Number.isNaN(y)) return String(a) === String(b)
  return x === y
}

// Break a library-relative path into the roles the media type cares about.
//
// The last role is always the item folder. The roles before it are its
// containers, filled from the outside in and present only when the path is
// deep enough to have them: a book two levels down has an author and no
// series, which is a real arrangement rather than a missing segment.
function describeLocation(relativePath, { roles, names }) {
  const segments = String(relativePath ?? '').split(path.sep).filter(Boolean)
  const containers = roles.slice(0, -1)
  const folderName = segments[segments.length - 1] ?? ''

  const out = { folderName }
  containers.forEach((role, i) => {
    out[role.id] = segments.length >= i + 2 ? segments[i] : null
  })
  return { ...out, ...names.parse(folderName) }
}

// Returns which components differ, plus two summary flags:
//   structural — the item is in the wrong place, or its number/id is wrong
//   cosmetic   — everything is in the right place and only the title text
//                differs, i.e. renaming would not improve the organisation
function diffLocation(currentRelative, proposedRelative, type) {
  const { roles, names } = type
  const a = describeLocation(currentRelative, type)
  const b = describeLocation(proposedRelative, type)

  const containers = roles.slice(0, -1)
  const parts = {}
  for (const role of containers) parts[role.id] = a[role.id] !== b[role.id]
  Object.assign(parts, names.compare(a, b))

  // Being in the wrong container is always structural; which parts of the
  // *name* are is the type's call.
  const structural =
    containers.some(role => parts[role.id]) || names.structural.some(key => parts[key])
  const any = Object.values(parts).some(Boolean)

  return {
    ...parts,
    structural,
    cosmetic: any && !structural,
    changed: any,
    current: a,
    proposed: b,
  }
}

// Human-readable list of what a move would actually correct, containers first
// and then the name, in the order the type declares.
function describeDiff(diff, { roles, names }) {
  if (!diff) return []
  const out = []
  for (const role of roles.slice(0, -1)) {
    if (diff[role.id]) out.push(role.label)
  }
  for (const key of names.order) {
    if (diff[key]) out.push(names.labels[key])
  }
  return out
}

module.exports = { describeLocation, diffLocation, describeDiff, sameNumber }
