import React from 'react'

// Show where a book is and where it would go, as library-relative paths with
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
// path grew a level. Author is always first, the book folder always last,
// and anything between them is the series.
function roles(segments) {
  if (segments.length === 0) return { author: null, series: null, book: null }
  if (segments.length === 1) return { author: null, series: null, book: segments[0] }
  return {
    author: segments[0],
    series: segments.length > 2 ? segments.slice(1, -1).join('/') : null,
    book: segments[segments.length - 1],
  }
}

const ORDER = ['author', 'series', 'book']

function Line({ marker, from, to, side }) {
  const mine = side === 'to' ? to : from
  const visible = ORDER
    .map(role => ({ role, value: mine[role], changed: from[role] !== to[role] }))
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

export default function PathDiff({ from, to, summary }) {
  const fromRoles = roles(splitPath(from))
  const toRoles = to ? roles(splitPath(to)) : fromRoles

  return (
    <div className="path-diff">
      <Line marker="now" from={fromRoles} to={toRoles} side="from" />
      {to && <Line marker="new" from={fromRoles} to={toRoles} side="to" />}
      {summary?.length > 0 && (
        <div className="path-summary">Fixes {summary.join(', ')}</div>
      )}
    </div>
  )
}
