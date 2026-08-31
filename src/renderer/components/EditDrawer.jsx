import React, { useState, useEffect, useRef, useCallback } from 'react'
import { valueAt } from '../../shared/fields.mjs'

// Override an item's metadata by hand, or by picking a different match from the
// provider. Typing only ever previews — nothing is written until Apply — so
// Cancel genuinely discards. Sanitisation and path validation stay in the main
// process; this is just the form.
//
// Which fields the form has is the media type's answer, down to what a valid
// one looks like: a book is edited by author, series and ASIN, a film by year,
// edition and IMDb id. Nothing here names any of them.

function fieldsFrom(metadata, editFields, fallbackTitle = '') {
  const out = {}
  for (const field of editFields) {
    const found = valueAt(metadata, field.from ?? field.id)
    out[field.id] = String(found ?? (field.required && fallbackTitle ? fallbackTitle : '') ?? '')
  }
  return out
}

const initialFields = (item, editFields) =>
  fieldsFrom(item.metadata ?? {}, editFields, item.folderName)

// A pasted provider URL ends in the id's own path segment
// (.../Honourbound-Audiobook/B01HIRMCAI) and a pasted bare id is just that
// segment on its own — either way, splitting on `/` and testing each piece
// against the id field's own `pattern` finds it. Reusing that pattern (the
// same one editFields already validates the ASIN box against) is what keeps
// this generic rather than knowing Audible's id shape by name.
function extractProviderId(raw, pattern) {
  const text = String(raw ?? '').trim()
  if (!text || !pattern) return null
  const re = new RegExp(pattern, 'i')
  const segments = text.split(/[?#]/)[0].split('/').map(s => s.trim()).filter(Boolean)
  for (let i = segments.length - 1; i >= 0; i--) {
    if (re.test(segments[i])) return segments[i]
  }
  return null
}

// A field is wrong when it does not match the shape the type declared, or when
// it has been filled in without the field it depends on — a series number
// means nothing without a series.
function validate(values, editFields) {
  const errors = {}
  for (const field of editFields) {
    const value = String(values[field.id] ?? '').trim()

    if (field.required && !value) {
      errors[field.id] = 'Required'
      continue
    }
    if (value && field.pattern && !new RegExp(field.pattern, 'i').test(value)) {
      errors[field.id] = field.patternHelp ?? 'Not a valid value'
      continue
    }
    if (value && field.requires && !String(values[field.requires] ?? '').trim()) {
      errors[field.requires] = field.requiresHelp ?? 'Needed for this'
    }
  }
  return errors
}

export default function EditDrawer({ item, type, libraryId, scanId, onClose, onApplied }) {
  const editFields = type?.editFields ?? []
  const [fields, setFields] = useState(() => initialFields(item, editFields))
  const [baseline] = useState(() => initialFields(item, editFields))

  const [searchQuery, setSearchQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState(null)
  const [searchError, setSearchError] = useState(null)

  const [preview, setPreview] = useState(item.proposedPath ?? item.path)
  const [previewing, setPreviewing] = useState(false)
  const [saving, setSaving] = useState(false)

  const drawerRef = useRef(null)

  // A search result summarised the way the review card summarises an item, so
  // the two read the same and neither knows what it is looking at.
  const card = type?.card ?? {}
  const pillFor = r => {
    const pill = valueAt(r, card.pill)
    if (!pill) return null
    const detail = valueAt(r, card.pillDetail?.field)
    return detail ? `${pill} ${card.pillDetail.prefix ?? ''}${detail}` : String(pill)
  }

  const errors = validate(fields, editFields)
  const hasErrors = Object.keys(errors).length > 0
  const dirty = Object.keys(fields).some(k => fields[k] !== baseline[k])

  function set(key, value) {
    setFields(f => ({ ...f, [key]: value }))
  }

  const requestClose = useCallback(() => {
    if (dirty && !confirm('Discard your changes to this match?')) return
    onClose()
  }, [dirty, onClose])

  // Preview only. This never writes to the session, so abandoning the drawer
  // leaves the saved proposal exactly as it was.
  useEffect(() => {
    if (hasErrors) return
    let cancelled = false
    const t = setTimeout(async () => {
      setPreviewing(true)
      const result = await window.electron.previewProposal(scanId, item.path, fields)
      if (cancelled) return
      setPreviewing(false)
      if (result?.proposedPath) setPreview(result.proposedPath)
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [item.path, fields, hasErrors])

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); requestClose() }
    }
    const node = drawerRef.current
    node?.addEventListener('keydown', onKey)
    node?.querySelector('input')?.focus()
    return () => node?.removeEventListener('keydown', onKey)
  }, [requestClose])

  // A pasted link or id is unambiguous, so it skips fuzzy search entirely —
  // exactly the fast path for when a human has already gone and confirmed the
  // right one themselves. Detection needs no network call: the id field's own
  // `pattern` (already sent for its own validation) says what one looks like.
  const idPattern = editFields.find(f => f.id === type?.idField)?.pattern

  async function runSearch() {
    setSearching(true)
    setSearchError(null)

    const raw = searchQuery.trim()
    const pastedId = raw ? extractProviderId(raw, idPattern) : null
    if (pastedId) {
      const res = await window.electron.fetchMetadataById(libraryId, pastedId)
      setSearching(false)
      if (res?.metadata) {
        setSearchError(null)
        setSearchResults([{ ...res.metadata, matchScore: 1 }])
      } else {
        setSearchError(res?.error ?? `No ${type?.idLabel ?? 'match'} found for that.`)
        setSearchResults([])
      }
      return
    }

    const q = raw || fields.title
    // What narrows the search beside the title is the type's — an author for a
    // book, a year for a film.
    const narrow = type?.searchWith ? (fields[type.searchWith] || null) : null
    const res = await window.electron.searchMetadata(libraryId, q, narrow)
    setSearching(false)
    setSearchError(res.error)
    setSearchResults(res.results)
  }

  function pickResult(r) {
    setFields(fieldsFrom(r, editFields))
  }

  async function handleApply() {
    if (hasErrors) return
    setSaving(true)
    const updated = await window.electron.rebuildProposal(scanId, item.path, fields)
    setSaving(false)
    onApplied?.(updated)
    onClose()
  }

  return (
    <div className="drawer-backdrop" onClick={requestClose}>
      <div
        className="drawer"
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="Edit match"
        onClick={e => e.stopPropagation()}
      >
        <div className="drawer-header">
          <h3>Edit match</h3>
          <button onClick={requestClose}>Close</button>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Current folder</div>
          <code className="drawer-path">{item.path}</code>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Search {type?.service ?? 'the provider'}</div>
          <div className="drawer-row">
            <input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={
                idPattern
                  ? `Search, or paste a link / ${type.idLabel}… (default: "${fields.title}")`
                  : `Search… (default: "${fields.title}")`
              }
              onKeyDown={e => e.key === 'Enter' && runSearch()}
            />
            <button onClick={runSearch} disabled={searching}>
              {searching ? 'Searching…' : 'Search'}
            </button>
          </div>
          {searchError && <p className="error-msg">Lookup failed: {searchError}</p>}
          {searchResults && searchResults.length === 0 && (
            <p className="drawer-empty">No results.</p>
          )}
          {searchResults && searchResults.length > 0 && (
            <div className="search-results">
              {searchResults.map((r, i) => (
                <button key={r[type?.idField] ?? i} className="search-result" onClick={() => pickResult(r)}>
                  <div className="search-result-title">
                    {valueAt(r, card.title ?? 'title')}
                    {typeof r.matchScore === 'number' && (
                      <span className="search-result-score">{Math.round(r.matchScore * 100)}%</span>
                    )}
                  </div>
                  <div className="search-result-sub">
                    {[
                      valueAt(r, card.byline) ?? '—',
                      pillFor(r),
                      type?.idField ? r[type.idField] : null,
                    ].filter(Boolean).join(' · ')}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="drawer-section">
          <div className="drawer-label">Overrides</div>
          <div className="drawer-grid">
            {editFields.map(field => (
              <Field
                key={field.id}
                label={field.label}
                value={fields[field.id] ?? ''}
                onChange={v => set(field.id, v)}
                placeholder={field.placeholder}
                error={errors[field.id]}
              />
            ))}
          </div>
        </div>

        <div className="drawer-section">
          <div className="drawer-label">New destination {previewing ? '…' : ''}</div>
          {hasErrors
            ? <p className="drawer-empty">Fix the fields above to see the destination.</p>
            : <code className="drawer-path to">{preview}</code>}
        </div>

        <div className="drawer-actions">
          <button onClick={requestClose}>Cancel</button>
          <button className="primary" onClick={handleApply} disabled={saving || hasErrors || !dirty}>
            {saving ? 'Saving…' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  )
}

function Field({ label, value, onChange, placeholder, error }) {
  return (
    <label className={error ? 'field-error' : undefined}>
      {label}
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} spellCheck={false} />
      {error && <span className="field-error-msg">{error}</span>}
    </label>
  )
}
