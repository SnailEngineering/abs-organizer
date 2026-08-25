import React, { useState, useEffect, useRef } from 'react'

// A button that asks once before doing something irreversible. Replaces two
// different idioms that used to sit on the same action — a click-twice button
// in the summary and a native confirm() in the history list — with one, so
// "undo" behaves the same wherever it is offered.
//
// The armed state expires on its own, because a confirmation the user has
// forgotten about is not a confirmation.

const ARM_TIMEOUT_MS = 4000

export default function ConfirmButton({
  children, confirmLabel = 'Click again to confirm', busyLabel = 'Working…',
  onConfirm, busy = false, disabled = false, className = '',
}) {
  const [armed, setArmed] = useState(false)
  const timer = useRef(null)

  useEffect(() => () => clearTimeout(timer.current), [])

  useEffect(() => {
    if (!armed) return
    timer.current = setTimeout(() => setArmed(false), ARM_TIMEOUT_MS)
    return () => clearTimeout(timer.current)
  }, [armed])

  function handleClick() {
    if (busy || disabled) return
    if (!armed) { setArmed(true); return }
    setArmed(false)
    onConfirm()
  }

  return (
    <button
      className={`${className} ${armed ? 'confirm-armed' : ''}`.trim()}
      onClick={handleClick}
      onBlur={() => setArmed(false)}
      disabled={disabled || busy}
    >
      {busy ? busyLabel : armed ? confirmLabel : children}
    </button>
  )
}
