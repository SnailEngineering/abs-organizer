import React, { useState } from 'react'
import MediaIcon from './MediaIcon'
import SettingsFields from './SettingsFields'

// Pick a media type, pick its root folder, name it, fill in whatever the type
// says it needs. Three steps rather than one form because the second and third
// depend on the first: the folder is validated against the chosen type, and the
// fields on the last step are the ones that type declares.

const STEPS = ['type', 'folder', 'details']

export default function AddLibrary({ types, onCancel, onAdded }) {
  const [step, setStep] = useState('type')
  const [type, setType] = useState(null)
  const [rootPath, setRootPath] = useState('')
  const [check, setCheck] = useState(null)
  const [name, setName] = useState('')
  const [options, setOptions] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  function chooseType(next) {
    setType(next)
    setName(next.label)
    setOptions(Object.fromEntries(
      (next.settings ?? []).filter(f => f.default !== undefined).map(f => [f.id, f.default])
    ))
    setCheck(null)
    setStep('folder')
  }

  async function browse() {
    const selected = await window.electron.openFolderDialog()
    if (selected) {
      setRootPath(selected)
      setCheck(await window.electron.inspectRoot(selected, type.id))
    }
  }

  async function verifyFolder() {
    const result = await window.electron.inspectRoot(rootPath.trim(), type.id)
    setCheck(result)
    if (result.ok) setStep('details')
  }

  async function create() {
    setBusy(true)
    setError(null)
    try {
      const result = await window.electron.addLibrary({
        mediaType: type.id,
        rootPath: rootPath.trim(),
        name,
        options,
      })
      onAdded(result)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  const missing = (type?.settings ?? []).filter(f => f.credential && !String(options[f.id] ?? '').trim())

  return (
    <div className="drawer-backdrop" onClick={onCancel}>
      <div className="confirm-modal add-library" onClick={e => e.stopPropagation()}>
        <div className="drawer-header">
          <h3>Add a library</h3>
          <button className="link-btn" onClick={onCancel}>Cancel</button>
        </div>

        <ol className="step-trail">
          {STEPS.map((id, i) => (
            <li key={id} className={id === step ? 'active' : (STEPS.indexOf(step) > i ? 'done' : '')}>
              {{ type: 'Media type', folder: 'Folder', details: 'Details' }[id]}
            </li>
          ))}
        </ol>

        {step === 'type' && (
          <div className="type-grid">
            {types.map(option => {
              const soon = option.status === 'coming-soon'
              return (
                <button
                  key={option.id}
                  className={`type-tile${soon ? ' soon' : ''}`}
                  disabled={soon}
                  onClick={() => chooseType(option)}
                >
                  <MediaIcon type={option} />
                  <span className="type-tile-name">{option.label}</span>
                  <span className="type-tile-sub">{soon ? 'Coming soon' : option.service}</span>
                </button>
              )
            })}
          </div>
        )}

        {step === 'folder' && (
          <>
            <p className="confirm-lead">
              Where your {type.label.toLowerCase()} live. Snail Wrangler reads this folder and
              everything under it; nothing is written until you approve a move.
            </p>
            <div className="path-row">
              <input
                value={rootPath}
                autoFocus
                spellCheck={false}
                placeholder="/Volumes/CoyoteLake/Audiobooks"
                aria-label="Library folder"
                onChange={e => { setRootPath(e.target.value); setCheck(null) }}
                onKeyDown={e => e.key === 'Enter' && verifyFolder()}
              />
              <button onClick={browse}>Browse</button>
            </div>
            {check && !check.ok && <p className="error-msg">{check.reason}</p>}
            {check?.ok && check.existing && (
              <div className="confirm-warnings">
                <span>
                  <strong>Already a library.</strong> “{check.existing.name}” is this folder,
                  as {type.label.toLowerCase()}. Continuing opens it rather than adding a second.
                </span>
              </div>
            )}
            {check?.ok && !check.existing && check.alsoHere?.length > 0 && (
              <div className="confirm-warnings">
                <span>
                  <strong>Shared root.</strong> “{check.alsoHere[0].name}” already uses this folder
                  for a different media type. That is allowed — both will scan it.
                </span>
              </div>
            )}
            <div className="drawer-actions">
              <button onClick={() => setStep('type')}>Back</button>
              <button className="primary" onClick={verifyFolder} disabled={!rootPath.trim()}>
                Continue
              </button>
            </div>
          </>
        )}

        {step === 'details' && (
          <>
            <div className="config-row">
              <label className="config-field" htmlFor="library-name">
                Library name
                <input
                  id="library-name"
                  value={name}
                  autoFocus
                  onChange={e => setName(e.target.value)}
                />
              </label>
              <p className="config-hint">
                What this library is called on the home screen. Handy once there are two of the
                same kind.
              </p>
            </div>

            <SettingsFields
              type={type}
              options={options}
              onChange={(id, value) => setOptions(prev => ({ ...prev, [id]: value }))}
            />

            {missing.length > 0 && (
              <p className="config-hint">
                Without {missing.map(f => f.label).join(' and ')}, the library is added but can’t
                look anything up yet. You can fill it in later.
              </p>
            )}
            {error && <p className="error-msg">{error}</p>}

            <div className="drawer-actions">
              <button onClick={() => setStep('folder')}>Back</button>
              <button className="primary" onClick={create} disabled={busy}>
                {busy ? 'Adding…' : 'Add library'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
