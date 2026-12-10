import React, { useState, useEffect, useRef } from 'react'

// How a library's folders are laid out: one of its media type's presets, or a
// pattern written by hand. Both are the same thing to the main process — a
// preset is just a pattern with a name — so what is stored is either the
// preset's id or the pattern itself.
//
// The preview is the point of this screen. A pattern is hard to read and easy
// to get subtly wrong, so every keystroke is laid out against real items from
// the library's newest scan rather than against an invented example.

const CUSTOM = '__custom__'
const DEBOUNCE = 250

export default function LayoutPicker({ card, layout, onChange }) {
  const presets = card.type?.templates ?? []
  const tokens = card.type?.tokens ?? []

  const matched = presets.find(t => t.id === layout)
  const chosen = matched?.id ?? (layout ? CUSTOM : presets[0]?.id)
  const [custom, setCustom] = useState(matched || !layout ? (presets[0]?.pattern ?? '') : layout)
  const [preview, setPreview] = useState(null)

  // The preview follows what is *typed*, not what is saved, so it has to be
  // re-asked on every change — debounced, because each one is a query.
  const timer = useRef(null)
  useEffect(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      setPreview(await window.electron.previewLayout(card.id, layout ?? presets[0]?.id ?? null))
    }, DEBOUNCE)
    return () => clearTimeout(timer.current)
  }, [card.id, layout])

  function pick(id) {
    onChange(id === CUSTOM ? (custom || presets[0]?.pattern || '') : id)
  }

  function editCustom(value) {
    setCustom(value)
    onChange(value)
  }

  if (presets.length === 0) {
    return (
      <p className="config-hint">
        {card.type?.label} folders don't have a layout to choose yet.
      </p>
    )
  }

  return (
    <>
      <div className="layout-presets">
        {presets.map(preset => (
          <label key={preset.id} className={`layout-preset${chosen === preset.id ? ' chosen' : ''}`}>
            <input
              type="radio"
              name={`layout-${card.id}`}
              checked={chosen === preset.id}
              onChange={() => pick(preset.id)}
            />
            <span className="layout-preset-body">
              <span className="layout-preset-label">{preset.label}</span>
              {preset.help && <span className="config-hint">{preset.help}</span>}
              <code className="layout-pattern">{preset.pattern}</code>
            </span>
          </label>
        ))}

        <label className={`layout-preset${chosen === CUSTOM ? ' chosen' : ''}`}>
          <input
            type="radio"
            name={`layout-${card.id}`}
            checked={chosen === CUSTOM}
            onChange={() => pick(CUSTOM)}
          />
          <span className="layout-preset-body">
            <span className="layout-preset-label">Something else</span>
            <span className="config-hint">
              A pattern of your own. <code>/</code> is a folder boundary and{' '}
              <code>{'{name?}'}</code> drops its folder when empty. Text <em>inside</em> the
              braces goes with the value — the brackets in <code>{'{ [asin]}'}</code> vanish for
              a book with no ASIN, where the same brackets written outside them would not.
            </span>
            <input
              className="layout-input"
              value={custom}
              spellCheck={false}
              aria-label="Custom layout pattern"
              onFocus={() => chosen !== CUSTOM && pick(CUSTOM)}
              onChange={e => editCustom(e.target.value)}
            />
          </span>
        </label>
      </div>

      {chosen === CUSTOM && tokens.length > 0 && (
        <p className="config-hint layout-tokens">
          {tokens.map(t => (
            <span key={t.id} className="layout-token" title={t.help ?? t.label}>
              <code>{`{${t.id}}`}</code> {t.label}
            </span>
          ))}
        </p>
      )}

      <div className="layout-preview-block">
        <span className="config-label">What that does to your {(card.type?.unit ?? 'items').toLowerCase()}</span>
        <LayoutPreview card={card} preview={preview} />
      </div>
    </>
  )
}

// What the chosen layout would do to four real items, spread across the
// library so a series book sits next to a standalone one. An item already in
// the right place shows as unchanged rather than as a move to itself.
function LayoutPreview({ card, preview }) {
  if (!preview) return <p className="config-hint">Laying out a few of your {(card.type?.unit ?? 'items').toLowerCase()}…</p>
  if (preview.error) return <p className="error-msg">{preview.error}</p>
  if (preview.samples.length === 0) {
    return (
      <p className="config-hint">
        Nothing to preview against yet — scan this library and the layout is shown against real
        {' '}{(card.type?.unit ?? 'items').toLowerCase()}.
      </p>
    )
  }

  return (
    <div className="layout-preview">
      {preview.samples.map(sample => (
        <div className="layout-sample" key={sample.from}>
          <code className="layout-from">{sample.from}</code>
          {sample.error
            ? <span className="error-msg">{sample.error}</span>
            : sample.to === sample.from
              ? <span className="layout-unchanged">unchanged</span>
              : <code className="layout-to">{sample.to}</code>}
        </div>
      ))}
    </div>
  )
}
