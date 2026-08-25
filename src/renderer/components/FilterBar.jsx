import React, { useState, useRef, useCallback } from 'react'

// The filter bar, with an explanation of each filter on hover or focus.
//
// The tooltip is positioned fixed rather than nested inside a tab. The bar
// scrolls horizontally, and a scroll container clips on both axes, so a
// tooltip parented to a tab would be cut off by the bar's own edge.

const GAP = 8
const MARGIN = 12
const WIDTH = 260

export default function FilterBar({ filters, counts, active, onChange }) {
  const [tip, setTip] = useState(null)
  const hideTimer = useRef(null)

  const show = useCallback((event, filter) => {
    if (!filter.help) return
    clearTimeout(hideTimer.current)
    const rect = event.currentTarget.getBoundingClientRect()
    const left = Math.min(
      Math.max(MARGIN, rect.left),
      Math.max(MARGIN, window.innerWidth - WIDTH - MARGIN)
    )
    setTip({ text: filter.help, left, top: rect.bottom + GAP })
  }, [])

  const hide = useCallback(() => {
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setTip(null), 60)
  }, [])

  return (
    <>
      <div className="filter-bar" role="tablist" aria-label="Filter books">
        {filters.map(f => {
          const count = counts[f.id] ?? 0
          const isActive = active === f.id
          return (
            <button
              key={f.id}
              className={`filter-tab ${isActive ? 'active' : ''}`}
              onClick={() => onChange(f.id)}
              onMouseEnter={e => show(e, f)}
              onMouseLeave={hide}
              onFocus={e => show(e, f)}
              onBlur={hide}
              disabled={count === 0 && !isActive}
              role="tab"
              aria-selected={isActive}
              aria-label={f.help ? `${f.label}: ${f.help}` : f.label}
            >
              {f.label}
              <span className="filter-count">{count}</span>
            </button>
          )
        })}
      </div>

      {tip && (
        <div
          className="filter-tip"
          role="tooltip"
          style={{ left: tip.left, top: tip.top, width: WIDTH }}
        >
          {tip.text}
        </div>
      )}
    </>
  )
}
