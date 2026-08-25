import { useState, useEffect, useRef, useCallback } from 'react'

// Keyboard triage plus incremental rendering for the review list.
//
// Both exist for the same reason: a real library is thousands of books. All
// of them rendered at once is thousands of cards and thousands of remote
// cover images in the DOM, and all of them reviewed by mouse is thousands of
// round trips to a small button on the right-hand edge.

const PAGE_SIZE = 60
const GROW_WHEN_WITHIN = 15

export default function useListNavigation({ items, onApprove, onEdit, onSearchFocus }) {
  const [cursor, setCursor] = useState(-1)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const containerRef = useRef(null)
  const sentinelRef = useRef(null)

  // Reset when the underlying list changes shape (filter or search).
  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
    setCursor(c => (c >= items.length ? items.length - 1 : c))
  }, [items.length])

  const grow = useCallback(() => {
    setVisibleCount(c => Math.min(c + PAGE_SIZE, items.length))
  }, [items.length])

  // Render more as the end of the list comes into view.
  useEffect(() => {
    const node = sentinelRef.current
    if (!node || visibleCount >= items.length) return
    const observer = new IntersectionObserver(
      entries => { if (entries.some(e => e.isIntersecting)) grow() },
      { root: containerRef.current, rootMargin: '400px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [grow, visibleCount, items.length])

  const move = useCallback(delta => {
    setCursor(prev => {
      const next = Math.max(0, Math.min(items.length - 1, (prev < 0 ? -1 : prev) + delta))
      // Keep the rendered window ahead of the cursor so j never runs off the end.
      setVisibleCount(c => (next + GROW_WHEN_WITHIN >= c ? Math.min(c + PAGE_SIZE, items.length) : c))
      return next
    })
  }, [items.length])

  useEffect(() => {
    if (cursor < 0) return
    const el = containerRef.current?.querySelector(`[data-index="${cursor}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [cursor, visibleCount])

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
          e.preventDefault(); setCursor(0); break
        case 'G':
          e.preventDefault(); setCursor(items.length - 1); setVisibleCount(items.length); break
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
  }, [cursor, items, move, onApprove, onEdit, onSearchFocus])

  return {
    cursor,
    setCursor,
    visibleCount,
    containerRef,
    sentinelRef,
    hasMore: visibleCount < items.length,
    grow,
  }
}
