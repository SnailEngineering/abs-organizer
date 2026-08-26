import React from 'react'

// Show where an item is and where it would go, as library-relative paths with
// the segments that actually change picked out.
//
// The absolute paths these replace were truncated from the right, so every
// line read "/Volumes/CoyoteLake/Audiobooks/Brandon Sander…" — the prefix is
// identical on every row, and the part that differs is the part that got cut.

const SEP = /[\\/]/

function splitPath(p) {
  return String(p ?? '').split(SEP).filter(Boolean)
}

// Segments are compared by the role they play, not by position. A proposal
// that inserts a series folder shifts everything below it, so comparing
// position to position would report the author as changed merely because the
// path grew a level.
//
// What the roles are is the media type's answer — author / series / book for
// audiobooks, show / season / episode for TV. The last one is always the item
// itself; the ones before it are its containers, filled outermost first, and a
// path deeper than the named roles collapses its surplus into the innermost
// container rather than being dropped.
function byRole(segments, roles) {
  const out = Object.fromEntries(roles.map(r => [r.id, null]))
  if (segments.length === 0) return out

  out[roles[roles.length - 1].id] = segments[segments.length - 1]

  const containers = roles.slice(0, -1)
  const middle = segments.slice(0, -1)
  containers.forEach((role, i) => {
    const last = i === containers.length - 1
    if (last) out[role.id] = middle.length > i ? middle.slice(i).join('/') : null
    else out[role.id] = middle[i] ?? null
  })
  return out
}

function Line({ marker, from, to, side, roles }) {
  const mine = side === 'to' ? to : from
  const visible = roles
    .map(({ id }) => ({ role: id, value: mine[id], changed: from[id] !== to[id] }))
    .filter(r => r.value != null)

  return (
    <div className="path-row-line">
      <span className={`path-marker ${side === 'to' ? 'to' : ''}`}>{marker}</span>
      <span className="path-segments">
        {visible.length === 0 && <span className="path-seg-empty">(library root)</span>}
        {visible.map((seg, i) => (
          <React.Fragment key={seg.role}>
            {i > 0 && <span className="path-sep">/</span>}
            <span className={seg.changed ? `path-seg changed ${side}` : 'path-seg'}>{seg.value}</span>
          </React.Fragment>
        ))}
      </span>
    </div>
  )
}

export default function PathDiff({ from, to, summary, roles }) {
  // A type that has not declared its roles yet still has an item folder.
  const declared = roles?.length ? roles : [{ id: 'item', label: 'item' }]

  // A type with no container role — a movie belongs directly under the library
  // root — still has to show what it is sitting inside, or a film moving off a
  // genre shelf renders as two identical lines and the move looks like nothing
  // at all. The core's own `location` fills in where the type names nothing.
  const shape = declared.length === 1
    ? [{ id: 'location', label: 'location' }, ...declared]
    : declared
  const fromRoles = byRole(splitPath(from), shape)
  const toRoles = to ? byRole(splitPath(to), shape) : fromRoles

  return (
    <div className="path-diff">
      <Line marker="now" from={fromRoles} to={toRoles} side="from" roles={shape} />
      {to && <Line marker="new" from={fromRoles} to={toRoles} side="to" roles={shape} />}
      {summary?.length > 0 && (
        <div className="path-summary">Fixes {summary.join(', ')}</div>
      )}
    </div>
  )
}
