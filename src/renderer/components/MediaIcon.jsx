import React from 'react'

// The icon comes from the media-type registry as SVG path markup, which is why
// it is injected rather than imported: the registry is the one place a media
// type is described, and Phase 4's interface names `icon` as part of it. The
// strings are constants in `src/main/media/types.js` — never user input, never
// anything fetched.
export default function MediaIcon({ type }) {
  if (!type?.icon) return <div className="media-icon" aria-hidden="true" />
  return (
    <div className="media-icon">
      <svg viewBox="0 0 48 48" aria-hidden="true" dangerouslySetInnerHTML={{ __html: type.icon }} />
    </div>
  )
}
