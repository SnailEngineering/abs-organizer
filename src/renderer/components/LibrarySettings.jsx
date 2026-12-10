import React, { useState, useEffect } from 'react'
import ConfirmButton from './ConfirmButton'
import SettingsFields from './SettingsFields'
import LayoutPicker from './LayoutPicker'
import MediaIcon from './MediaIcon'
import { scanTime, count } from '../format'

// Everything about one library that isn't its contents. This is where the old
// LibraryConfig screen's region picker and cache stats ended up, now that the
// home screen — not a single hardcoded path — is what the app opens on.

export default function LibrarySettings({ card, onBack, onSaved, onRemoved, onHistory, onDiscardScan }) {
  const [name, setName] = useState(card.name)
  const [rootPath, setRootPath] = useState(card.rootPath)
  const [options, setOptions] = useState(card.options ?? {})
  const [layout, setLayout] = useState(card.layout ?? null)
  const [rootCheck, setRootCheck] = useState(null)
  const [cacheStats, setCacheStats] = useState(null)
  const [clearing, setClearing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => { loadCacheStats() }, [card.id])

  async function loadCacheStats() {
    setCacheStats(await window.electron.getCacheStats(card.id))
  }

  async function browse() {
    const selected = await window.electron.openFolderDialog()
    if (!selected) return
    setRootPath(selected)
    setRootCheck(await window.electron.inspectRoot(selected, card.mediaType))
  }

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const moved = rootPath.trim() !== card.rootPath
      if (moved) {
        const check = await window.electron.inspectRoot(rootPath.trim(), card.mediaType)
        setRootCheck(check)
        if (!check.ok) throw new Error(check.reason)
      }
      await window.electron.updateLibrary(card.id, { name: name.trim() || card.name, rootPath: rootPath.trim(), options, layout })
      await onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  async function clearCache() {
    setClearing(true)
    await window.electron.clearCache(card.id)
    setClearing(false)
    await loadCacheStats()
  }

  const dirty =
    name !== card.name ||
    rootPath !== card.rootPath ||
    layout !== (card.layout ?? null) ||
    JSON.stringify(options) !== JSON.stringify(card.options ?? {})

  const cachedTotal = cacheStats
    ? cacheStats.asinHits + cacheStats.asinMisses + cacheStats.searchHits + cacheStats.searchMisses
    : 0

  return (
    <main className="home-view settings-view">
      <header className="topbar">
        <div className="brand">
          <button className="back-btn" onClick={onBack} aria-label="Back to libraries">←</button>
          Library settings
        </div>
      </header>

      <section className="settings-head">
        <MediaIcon type={card.type} />
        <div>
          <h1>{card.name}</h1>
          <p className="lede">
            {card.type?.label} · {count(card.metrics?.items)} {(card.type?.unit ?? 'items').toLowerCase()}
            {' · last scanned '}{scanTime(card.metrics?.lastScannedAt).toLowerCase()}
          </p>
        </div>
      </section>

      <section className="settings-block">
        <h2>Name and location</h2>
        <div className="config-row">
          <label className="config-field" htmlFor="settings-name">
            Display name
            <input id="settings-name" value={name} onChange={e => setName(e.target.value)} />
          </label>
        </div>
        <div className="config-row">
          <span className="config-label">Root folder</span>
          <div className="path-row">
            <input
              value={rootPath}
              spellCheck={false}
              aria-label="Root folder"
              onChange={e => { setRootPath(e.target.value); setRootCheck(null) }}
            />
            <button onClick={browse}>Browse</button>
          </div>
          <p className="config-hint">
            Scans store paths relative to this folder, so pointing it at the same library on a
            different mount keeps the scan. Pointing it somewhere else does not — rescan after.
          </p>
          {rootCheck && !rootCheck.ok && <p className="error-msg">{rootCheck.reason}</p>}
        </div>
      </section>

      {card.type?.settings?.length > 0 && (
        <section className="settings-block">
          <h2>{card.type.service}</h2>
          <SettingsFields
            type={card.type}
            options={options}
            saved={card.credentialsSet ?? []}
            onChange={(id, value) => setOptions(prev => ({ ...prev, [id]: value }))}
          />
        </section>
      )}

      <section className="settings-block">
        <h2>Layout</h2>
        <p className="config-hint">
          Where this library's folders should end up. Changing it changes what the next scan
          proposes — nothing already on disk moves until you approve it.
        </p>
        <LayoutPicker card={card} layout={layout} onChange={setLayout} />
      </section>

      {error && <p className="error-msg">{error}</p>}

      <div className="settings-actions">
        <button className="primary" onClick={save} disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>

      <section className="settings-block">
        <h2>Metadata cache</h2>
        <p className="config-hint">
          {cachedTotal > 0
            ? `${cachedTotal.toLocaleString()} cached ${card.type?.service?.toLowerCase() ?? 'lookups'}. Clearing means the next scan looks everything up again, one request a second.`
            : 'Nothing cached yet. Lookups are stored as they resolve, so a rescan is far quicker than a first scan.'}
        </p>
        {cachedTotal > 0 && (
          <div className="settings-actions left">
            <ConfirmButton onConfirm={clearCache} busy={clearing} busyLabel="Clearing…" confirmLabel="Confirm clear">
              Clear metadata cache
            </ConfirmButton>
          </div>
        )}
      </section>

      <section className="settings-block">
        <h2>Scans and history</h2>
        <div className="settings-actions left">
          <button onClick={onHistory}>Move history</button>
          {card.scanId && (
            <ConfirmButton onConfirm={onDiscardScan} confirmLabel="Confirm discard">
              Discard current scan
            </ConfirmButton>
          )}
        </div>
        <p className="config-hint">
          Discarding a scan drops what was found and everything approved in it. The library, its
          settings, the metadata cache and <code>moves.log</code> are untouched.
        </p>
      </section>

      <section className="settings-block danger-block">
        <h2>Remove library</h2>
        <p className="config-hint">
          Snail Wrangler forgets this library and its scans. <strong>No file or folder on disk is
          touched</strong>, and <code>moves.log</code> stays where it is next to the library, so
          past moves can still be undone by adding it back.
        </p>
        <div className="settings-actions left">
          <ConfirmButton className="danger-btn" onConfirm={onRemoved} confirmLabel="Confirm remove">
            Remove library
          </ConfirmButton>
        </div>
      </section>
    </main>
  )
}
