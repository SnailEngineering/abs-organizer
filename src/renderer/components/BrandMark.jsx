import React from 'react'

// The snail, lifted from `design-sprint/home-screen.js`. Phase 10 replaces it
// with the spiral from the app icon so the two match.
export default function BrandMark() {
  return (
    <svg className="snail" viewBox="0 0 52 42" aria-hidden="true">
      <path d="M12 29.5c0-8 6.3-14.5 14-14.5 6.9 0 12.5 5.1 12.5 11.5 0 4.8-3.8 8.5-8.5 8.5-3.8 0-6.8-2.8-6.8-6.2 0-2.8 2.2-5 5-5 2.1 0 3.8 1.5 3.8 3.5" />
      <path d="M4 35h34.5c5.2 0 8-2.1 9.5-6M12 29.5 8 21m4 8.5 7-7" />
      <circle cx="7.4" cy="19.8" r="1.1" fill="currentColor" />
      <circle cx="19.8" cy="21.1" r="1.1" fill="currentColor" />
    </svg>
  )
}
