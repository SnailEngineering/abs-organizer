import React, { useState, useEffect, useRef } from 'react'

// What "Re-scan" should do is not obvious once a library has real history
// behind it. Most of the time the point is to pick up new items without
// re-paying for the ones already resolved — but sometimes the library's own
// answers are what's wrong: a bad match that carried forward across every
// rescan since (see ipc.js's carryOverFrom), a stale provider cache, or just
// wanting a clean-slate check after fixing something by hand. One button
// cannot mean both, so Re-scan asks first rather than guessing which.

export default function RescanDialog({ libraryId, type, onCancel, onConfirm }) {
  const [mode, setMode] = useState('soft')
  const [cacheStats, setCacheStats] = useState(null)
  const ref = useRef(null)

  useEffect(() => {
    let cancelled = false
    window.electron.getCacheStats(libraryId).then(stats => { if (!cancelled) setCacheStats(stats) })
    return () => { cancelled = true }
  }, [libraryId])

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    ref.current?.querySelector('input[type="radio"]')?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const cachedTotal = cacheStats
    ? cacheStats.asinHits + cacheStats.asinMisses + cacheStats.searchHits + cacheStats.searchMisses
    : null
  const service = type?.service?.toLowerCase() ?? 'lookups'

  return (
    <div className="drawer-backdrop" onClick={onCancel}>
      <div
        className="confirm-modal"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Re-scan library"
        onClick={e => e.stopPropagation()}
      >
        <div className="drawer-header">
          <h3>Re-scan this library</h3>
          <button onClick={onCancel}>Close</button>
        </div>

        <div className="layout-presets">
          <label className={`layout-preset${mode === 'soft' ? ' chosen' : ''}`}>
            <input
              type="radio"
              name="rescan-mode"
              checked={mode === 'soft'}
              onChange={() => setMode('soft')}
            />
            <span className="layout-preset-body">
              <span className="layout-preset-label">Soft re-scan</span>
              <span className="config-hint">
                Walks the library again and looks up anything new. An item already resolved keeps
                its match — nothing is re-fetched, and the cache is untouched.
              </span>
            </span>
          </label>

          <label className={`layout-preset${mode === 'discard' ? ' chosen' : ''}`}>
            <input
              type="radio"
              name="rescan-mode"
              checked={mode === 'discard'}
              onChange={() => setMode('discard')}
            />
            <span className="layout-preset-body">
              <span className="layout-preset-label">Discard and re-scan</span>
              <span className="config-hint">
                Forgets this library's scan, so every item is identified again from scratch — but
                the {service} cache stays, so anything already cached still answers instantly.
                Only lookups that were never cached hit {service}. Fixes a match that's stuck on
                an old answer without paying to re-fetch everything else.
              </span>
            </span>
          </label>

          <label className={`layout-preset${mode === 'hard' ? ' chosen' : ''}`}>
            <input
              type="radio"
              name="rescan-mode"
              checked={mode === 'hard'}
              onChange={() => setMode('hard')}
            />
            <span className="layout-preset-body">
              <span className="layout-preset-label">Hard re-scan</span>
              <span className="config-hint">
                Also clears this library's {service} cache, so nothing is reused — every item is
                looked up again, one request a second.
                {cachedTotal > 0 && <> That's <strong>{cachedTotal.toLocaleString()}</strong> cached {service} gone.</>}
                {' '}Use this when the cached answer itself is wrong, not just the match Snail
                Wrangler picked from it.
              </span>
            </span>
          </label>
        </div>

        <div className="drawer-actions">
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" onClick={() => onConfirm(mode)}>
            {mode === 'soft' ? 'Re-scan' : mode === 'discard' ? 'Discard and re-scan' : 'Clear and re-scan'}
          </button>
        </div>
      </div>
    </div>
  )
}
