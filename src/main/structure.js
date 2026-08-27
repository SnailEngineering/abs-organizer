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

  const roleValues = {}
  containers.forEach((role, i) => {
    roleValues[role.id] = segments.length >= i + 2 ? segments[i] : null
  })
  const parsed = names.parse(folderName)

  return {
    folderName,
    // Everything above the item, kept whole. The roles below name the parts of
    // it a type has words for; this is what catches the rest.
    containerPath: segments.slice(0, -1).join(path.sep),
    // Flattened for readers that just want a value by name — the issue rules
    // ask for `current.series` and `proposed.year` without caring which half
    // it came from.
    ...roleValues,
    ...parsed,
    // ...and kept apart for the comparison below, which very much does care. A
    // television parser reads a `show` and a `season` out of a file's name
    // while the roles of the same names are its *folders*; flattened, one
    // silently overwrites the other and a renamed show folder is reported as
    // an unchanged one.
    roleValues,
    parsed,
  }
}

// Two components the core owns, for the differences a type's own vocabulary
// leaves unsaid. A type can word either better through `names.labels`.
//
//   location — it is somewhere else, and no path role accounts for it
//   name     — the folder is called something else, and no parsed part of the
//              name accounts for it
const LOCATION = 'location'
const NAME = 'name'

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
  for (const role of containers) parts[role.id] = a.roleValues[role.id] !== b.roleValues[role.id]

  const named = names.compare(a.parsed, b.parsed)
  Object.assign(parts, named)

  // A rename none of the parsed parts explain. A parser reads past what it is
  // meant to discard, so "Inception.2010.1080p.BluRay.x264-SPARKS" and
  // "Inception (2010)" come apart into exactly the same title and year — and
  // without this the folder whose name is the entire problem would be reported
  // as needing no change. Suppressed when a part already accounts for it, so a
  // film whose title merely differs is still reported once, as a title.
  parts[NAME] = a.folderName !== b.folderName && !Object.values(named).some(Boolean)

  // A move the type's own roles do not explain. A media type with one role —
  // a movie, which belongs directly under the library root — has no container
  // to compare, so without this a film sitting on a genre shelf would differ
  // in nothing and be reported as needing no move at all. Suppressed when a
  // role already accounts for it, so an audiobook changing author folder is
  // still reported once, as an author.
  parts[LOCATION] = a.containerPath !== b.containerPath && !containers.some(role => parts[role.id])

  // Being somewhere other than where you belong is always structural; which
  // parts of the *name* are is the type's call.
  // Whether being renamed outright is structural is the type's call, like the
  // rest of the name: release noise in a movie folder is the whole reason the
  // library needs tidying, while a book's differently-worded title is taste.
  const structural =
    containers.some(role => parts[role.id]) || parts[LOCATION] ||
    names.structural.some(key => parts[key])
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
  if (diff[LOCATION]) out.push(names.labels?.[LOCATION] ?? LOCATION)
  if (diff[NAME]) out.push(names.labels?.[NAME] ?? 'folder name')
  for (const key of names.order) {
    if (diff[key]) out.push(names.labels[key])
  }
  return out
}

// The order the reasons for a move are listed in, and the word for each, as the
// renderer needs them. `location` is the core's own and sits with the
// containers, because being in the wrong place matters more than being called
// the wrong thing.
function diffVocabulary({ roles, names }) {
  if (!names) return { order: [], labels: {} }
  const containers = roles.slice(0, -1)
  return {
    // Widest first: it is somewhere else, then it is called something else
    // entirely, then the particular parts of the name.
    order: [...containers.map(r => r.id), LOCATION, NAME, ...names.order],
    labels: {
      ...Object.fromEntries(containers.map(r => [r.id, r.label])),
      [LOCATION]: names.labels?.[LOCATION] ?? LOCATION,
      [NAME]: names.labels?.[NAME] ?? 'folder name',
      ...names.labels,
    },
  }
}

// The diff as it is worth keeping.
//
// `diffLocation` hands back both sides of the comparison in full — every role
// value and every parsed part of both names — because `computeIssues` reads
// them to word an issue ("No year in the folder name" rather than "Wrong
// year"). That happens once, in the same breath as the diff is made, and
// nothing ever reads them back out of the database: the review screen renders
// from the two paths, and a rebuild makes a fresh diff of its own.
//
// Kept, they were the single largest thing in the database — on an 18,000-track
// library, 14 MB of two objects per item that each hold their contents twice.
function storedDiff(diff) {
  if (!diff) return null
  const { current, proposed, ...flags } = diff
  return flags
}

module.exports = {
  describeLocation, diffLocation, describeDiff, diffVocabulary, sameNumber,
  storedDiff, LOCATION, NAME,
}
