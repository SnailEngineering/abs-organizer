import React from 'react'

// The app icon's shell spiral, reduced to one stroke so it survives at 26px and
// in a single colour. The curve is five half-circles of growing radius chained
// end to end — an Archimedean spiral drawn the compact way — which keeps the
// gap between coils wide enough to stay open when the mark is scaled down.
export default function BrandMark() {
  return (
    <svg className="snail" viewBox="0 0 36 32" aria-hidden="true">
      <path d="M20.75 14.1a2 2 0 0 1-4 0a4.6 4.6 0 0 1 9.2 0a7.6 7.6 0 0 1-15.2 0a10.9 10.9 0 0 1 21.8 0a14.55 14.55 0 0 1-29.1 0" />
    </svg>
  )
}
