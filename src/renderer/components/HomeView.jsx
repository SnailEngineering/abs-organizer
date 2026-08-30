import React from 'react'
import BrandMark from './BrandMark'
import MediaIcon from './MediaIcon'
import { scanTime, count } from '../format'

const THEME_OPTIONS = [
  { id: 'system', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
]

function ThemePicker({ theme, onChange }) {
  return (
    <div className="theme-picker" role="group" aria-label="Theme">
      {THEME_OPTIONS.map(option => (
        <button
          key={option.id}
          className={theme === option.id ? 'active' : ''}
          aria-pressed={theme === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function Metric({ label, value, problem }) {
  return (
    <div>
      <span className="metric-label">{label}</span>
      <span className={`metric-value${problem ? ' problem' : ''}`}>{value}</span>
    </div>
  )
}

// The primary action follows the card's state, because what a library needs
// next is the whole point of the state: a library nobody has scanned wants
// scanning, one missing its provider key wants that key, and one with a scan
// behind it wants opening.
function primaryAction(card, { onOpen, onScan, onSettings }) {
  switch (card.state.id) {
    case 'coming_soon':
      return { label: 'Coming soon', disabled: true, onClick: () => {} }
    case 'not_configured':
      return { label: 'Finish setup', onClick: () => onSettings(card) }
    case 'never_scanned':
      return { label: 'Scan library', onClick: () => onScan(card) }
    default:
      return { label: 'Open library →', onClick: () => onOpen(card) }
  }
}

function LibraryCard({ card, onOpen, onScan, onSettings }) {
  const { type, metrics, state } = card
  const action = primaryAction(card, { onOpen, onScan, onSettings })

  return (
    <article className={`library-card${type?.status === 'coming-soon' ? ' coming-soon' : ''}`}>
      <div className="card-topline">
        <span className="card-kind">{type?.kind ?? card.mediaType}</span>
        <span className={`status ${state.tone}`}>
          <i className="status-dot" />
          {state.label}
        </span>
      </div>

      <div className="card-main">
        <MediaIcon type={type} />
        <div>
          <div className="library-name-line">
            <h3>{card.name}</h3>
            <span className="library-service">{type?.service}</span>
          </div>
          <code className="library-path">{card.rootPath}</code>
        </div>
      </div>

      <div className="library-metrics">
        <Metric label={type?.unit ?? 'Items'} value={count(metrics.items)} />
        <Metric label="Issues" value={count(metrics.issues)} problem={metrics.issues > 0} />
        <Metric label="Last scanned" value={scanTime(metrics.lastScannedAt)} />
        <Metric label={type?.metric?.label ?? '—'} value={count(metrics.extra)} />
      </div>

      <div className="card-actions">
        <button onClick={() => onSettings(card)}>Library settings</button>
        <button className="primary" onClick={action.onClick} disabled={action.disabled}>
          {action.label}
        </button>
      </div>
    </article>
  )
}

export default function HomeView({ cards, theme, error, onThemeChange, onAdd, onOpen, onScan, onSettings }) {
  return (
    <main className="home-view">
      <header className="topbar">
        <div className="brand"><BrandMark />Snail Wrangler</div>
        <div className="topbar-right">
          <span className="tagline">A calmer home lab starts here</span>
          <ThemePicker theme={theme} onChange={onThemeChange} />
        </div>
      </header>

      <section className="home-intro">
        <p className="eyebrow">Keep your media library clean, organized, and clutter free.</p>
        <h1>Keep your media library<br />easy to find.</h1>
        <p className="lede">
          Point Snail Wrangler at a folder and it will show you every proposed move before
          anything is touched on disk.
        </p>
      </section>

      <section aria-labelledby="libraries-heading">
        <div className="section-heading">
          <h2 id="libraries-heading">Your libraries</h2>
          {cards.length > 0 && (
            <button className="primary" onClick={onAdd}>+ Add library</button>
          )}
        </div>

        {error && <p className="error-msg">{error}</p>}

        {cards.length === 0 ? (
          <div className="home-empty">
            <h3>No libraries yet</h3>
            <p>
              Add the folder an audiobook, movie, TV or music library lives in. Snail Wrangler
              reads it, looks each item up, and proposes a tidier layout — nothing moves until
              you approve it.
            </p>
            <button className="primary" onClick={onAdd}>+ Add library</button>
          </div>
        ) : (
          <>
            <div className="library-list">
              {cards.map(card => (
                <LibraryCard
                  key={card.id}
                  card={card}
                  onOpen={onOpen}
                  onScan={onScan}
                  onSettings={onSettings}
                />
              ))}
            </div>
            <button className="add-another" onClick={onAdd}>＋ Add another library</button>
          </>
        )}
      </section>
    </main>
  )
}
