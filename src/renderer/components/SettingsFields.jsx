import React from 'react'

// A media type declares the settings it needs — the Audible region, a TMDB key
// — and both the add-library flow and the settings screen render that list
// rather than knowing what an audiobook library wants. See `settings` in
// `src/main/media/`.

export function SettingsField({ field, value, onChange }) {
  const id = `field-${field.id}`

  // A switch reads the other way round: the label belongs beside the box, not
  // above it, and there is nothing to type.
  if (field.type === 'checkbox') {
    return (
      <div className="config-row">
        <label className="config-check" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={value ?? field.default ?? false}
            onChange={e => onChange(field.id, e.target.checked)}
          />
          <span>{field.label}</span>
        </label>
        {field.help && <p className="config-hint">{field.help}</p>}
      </div>
    )
  }

  return (
    <div className="config-row">
      <label className="config-field" htmlFor={id}>
        {field.label}
        {field.type === 'select' ? (
          <select id={id} value={value ?? field.default ?? ''} onChange={e => onChange(field.id, e.target.value)}>
            {field.options.map(option => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        ) : (
          <input
            id={id}
            type={field.type === 'password' ? 'password' : 'text'}
            value={value ?? ''}
            spellCheck={false}
            autoComplete="off"
            placeholder={field.credential ? 'Required' : ''}
            onChange={e => onChange(field.id, e.target.value)}
          />
        )}
      </label>
      {field.help && <p className="config-hint">{field.help}</p>}
    </div>
  )
}

export default function SettingsFields({ type, options, onChange }) {
  if (!type?.settings?.length) return null
  return (
    <>
      {type.settings.map(field => (
        <SettingsField key={field.id} field={field} value={options?.[field.id]} onChange={onChange} />
      ))}
    </>
  )
}
