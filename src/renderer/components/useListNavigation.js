import { useState, useEffect, useRef, useCallback } from 'react'

// Keyboard triage over a list the renderer no longer holds all of.
//
// The list is a window onto a query: `items` is what has been loaded, `offset`
// is where that window starts, and `total` is how many rows match. Moving the
// cursor towards the end asks for more; jumping to the end moves the window
// there rather than loading everything in between, which is what makes a
// library of any size navigable with j and k.

const GROW_WHEN_WITHIN = 15

export default function useListNavigation({
  items, total, offset = 0,
  onLoadMore, onJumpToStart, onJumpToEnd,
  onApprove, onEdit, onSearchFocus,
  resetKey,
}) {
  const [cursor, setCursor] = useState(-1)
  // Jumping to an edge takes a round trip, so the cursor is parked until the
  // window it asked for has actually arrived.
  const [pendingEdge, setPendingEdge] = useState(null)
  const containerRef = useRef(null)
  const sentinelRef = useRef(null)

  const loaded = offset + items.length
  const hasMore = loaded < total

  // A new filter or search is a different list entirely.
  useEffect(() => {
    setCursor(-1)
    setPendingEdge(null)
  }, [resetKey])

  useEffect(() => {
    setCursor(c => (c >= items.length ? items.length - 1 : c))
  }, [items.length])

  useEffect(() => {
    if (!pendingEdge) return
    if (pendingEdge === 'start' && offset === 0) {
      setCursor(0)
      setPendingEdge(null)
    } else if (pendingEdge === 'end' && loaded >= total && items.length > 0) {
      setCursor(items.length - 1)
      setPendingEdge(null)
    }
  }, [pendingEdge, offset, loaded, total, items.length])

  // Render more as the end of the list comes into view.
  useEffect(() => {
    const node = sentinelRef.current
    if (!node || !hasMore) return
    const observer = new IntersectionObserver(
      entries => { if (entries.some(e => e.isIntersecting)) onLoadMore?.() },
      { root: containerRef.current, rootMargin: '400px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [onLoadMore, hasMore, items.length])

  const move = useCallback(delta => {
    setCursor(prev => {
      const next = Math.max(0, Math.min(items.length - 1, (prev < 0 ? -1 : prev) + delta))
      // Keep the window ahead of the cursor so j never runs off the end.
      if (next + GROW_WHEN_WITHIN >= items.length) onLoadMore?.()
      return next
    })
  }, [items.length, onLoadMore])

  useEffect(() => {
    if (cursor < 0) return
    const el = containerRef.current?.querySelector(`[data-index="${cursor}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [cursor, items.length])

  useEffect(() => {
    function onKey(e) {
      const target = e.target
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)

      if (e.key === 'Escape' && typing) { target.blur(); return }
      if (typing) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      // A dialog owns the keyboard while it is open.
      if (document.querySelector('.drawer-backdrop')) return

      switch (e.key) {
        case '/':
          e.preventDefault(); onSearchFocus?.(); break
        case 'j': case 'ArrowDown':
          e.preventDefault(); move(1); break
        case 'k': case 'ArrowUp':
          e.preventDefault(); move(-1); break
        case 'g':
          e.preventDefault()
          if (offset > 0) { onJumpToStart?.(); setPendingEdge('start') } else setCursor(0)
          break
        case 'G':
          e.preventDefault()
          if (hasMore) { onJumpToEnd?.(); setPendingEdge('end') } else setCursor(items.length - 1)
          break
        case 'a': case ' ':
          if (cursor >= 0 && items[cursor]) { e.preventDefault(); onApprove?.(items[cursor]) }
          break
        case 'e': case 'Enter':
          if (cursor >= 0 && items[cursor]) { e.preventDefault(); onEdit?.(items[cursor]) }
          break
        default:
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cursor, items, move, offset, hasMore, onApprove, onEdit, onSearchFocus, onJumpToStart, onJumpToEnd])

  return { cursor, setCursor, containerRef, sentinelRef, hasMore, loaded }
}
