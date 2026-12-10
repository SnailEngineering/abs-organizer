const { app, BrowserWindow, dialog, nativeTheme, safeStorage, session, shell } = require('electron')
const path = require('path')
const { registerHandlers } = require('./ipc')
const settingsRepo = require('./db/repo/settings')
const scansRepo = require('./db/repo/scans')
const { backgroundFor } = require('../shared/theme.mjs')
const { migrateLegacyUserData } = require('./user-data-migration')
const { open } = require('./db')
const secrets = require('./secrets')
const { sealStoredCredentials } = require('./session')
const { importLegacyJson } = require('./db/import-json')
const { allowedNavigation } = require('./navigation')

const isDev = !app.isPackaged
const DEV_ORIGIN = 'http://localhost:5173'
const INDEX_PATH = path.join(__dirname, '../../dist/index.html')
const mayNavigate = allowedNavigation({ isDev, devOrigin: DEV_ORIGIN, indexPath: INDEX_PATH })

// Cover art per media type: Audible's CDN for audiobooks, TMDB's own image
// host for movies and TV, and the Internet Archive's Cover Art Archive for
// music. The archive.org entries are both load-bearing, not redundant —
// coverartarchive.org 307s to a bare archive.org URL, which itself 302s to
// whichever numbered subdomain actually has the bytes (dn710101.ca.archive.org
// and the like), so the wildcard covers the hop the bare origin cannot.
// Everything else the renderer needs is bundled; network calls all happen in
// the main process, so the renderer has no reason to reach anywhere else.
const IMAGE_HOSTS = [
  'https://m.media-amazon.com',
  'https://*.media-amazon.com',
  'https://*.ssl-images-amazon.com',
  'https://image.tmdb.org',
  'https://archive.org',
  'https://*.archive.org',
].join(' ')

function contentSecurityPolicy() {
  if (isDev) {
    // Vite serves modules over HTTP and pushes updates over a websocket.
    return [
      `default-src 'self' ${DEV_ORIGIN}`,
      `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${DEV_ORIGIN}`,
      `style-src 'self' 'unsafe-inline' ${DEV_ORIGIN}`,
      `img-src 'self' data: blob: ${IMAGE_HOSTS}`,
      `connect-src 'self' ${DEV_ORIGIN} ws://localhost:5173`,
      "object-src 'none'",
      "frame-src 'none'",
    ].join('; ')
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${IMAGE_HOSTS}`,
    "connect-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
  ].join('; ')
}

function applySecurityPolicy() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [contentSecurityPolicy()],
      },
    })
  })

  // Nothing in this app should ever ask for a camera, a microphone or a
  // location, so no permission request has a legitimate reason to succeed.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
}

function createWindow(background) {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    // Painted before the renderer has a first frame. Wrong here means a flash
    // of the other theme on every launch.
    backgroundColor: background,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload only bridges ipcRenderer, which works sandboxed. There is
      // no reason for renderer-side code to hold Node privileges.
      sandbox: true,
    },
  })

  // The renderer is a fixed local document. Anything that tries to navigate it
  // elsewhere, or open a window, is not something this app asked for — send
  // real links to the user's browser instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // Not "any file://": a file dropped on the window is a file:// URL too.
  win.webContents.on('will-navigate', (event, url) => {
    if (!mayNavigate(url)) event.preventDefault()
  })

  if (isDev) {
    win.loadURL(DEV_ORIGIN)
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(INDEX_PATH)
  }

  return win
}

// The one database connection. The renderer never sees it; everything reaches
// it over IPC.
let db = null

// One instance at a time. Two would share one database and could run two
// executes over the same library at once, each preflighting against a disk
// the other is changing. A second launch focuses the window already open.
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()

let win = null
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.focus()
})

// Anything that stops startup — a corrupt database, a full disk, a database
// from a newer build — would otherwise reject whenReady silently and leave a
// Dock icon with no window. Say what happened, and quit.
function startupFailed(err) {
  console.error('[startup]', err)
  const detail = err?.code === 'SCHEMA_TOO_NEW'
    ? err.message
    : `${err?.message ?? err}\n\nThe database is at ${path.join(app.getPath('userData'), 'snail-wrangler.db')}.`
  dialog.showErrorBox('Snail Wrangler could not start', detail)
  app.exit(1)
}

if (primary) app.whenReady().then(start).catch(startupFailed)

async function start() {
  const userDataDir = app.getPath('userData')

  // Before anything reads settings or the cache: if this install used to be
  // ABS Organizer, bring its data across to the renamed directory.
  const migration = migrateLegacyUserData(userDataDir)
  if (migration.copied?.length) console.log(`[userdata] copied from ${migration.source}: ${migration.copied.join(', ')}`)
  if (migration.failed?.length) console.warn('[userdata] migration incomplete, will retry next launch:', migration.failed)

  const dbPath = path.join(userDataDir, 'snail-wrangler.db')
  db = open(dbPath)

  // Then, once only: fold the JSON files this database replaces into it.
  try {
    const imported = await importLegacyJson(db, { userDataDir, dbPath })
    if (imported.imported?.length) {
      console.log(`[import] ${imported.imported.join(', ')} → ${JSON.stringify(imported.counts)}`)
    }
    if (imported.sessionSkipped) console.warn(`[import] ${imported.sessionSkipped}`)
  } catch (err) {
    // No marker was written, so the next launch tries again. The app is still
    // usable meanwhile — it just starts with an empty library.
    console.error('[import] failed, will retry next launch:', err.message)
  }

  // Nothing is scanning yet, so a scan that says it is was cut off by the
  // last run ending.
  const interrupted = scansRepo.settleInterrupted(db)
  if (interrupted) console.log(`[startup] ${interrupted} interrupted scan(s) marked cancelled`)

  // API keys go into the OS keychain's keeping from here on, and any saved
  // before that (or while no keychain was available) are sealed now.
  secrets.useBackend(safeStorage)
  try {
    const sealed = sealStoredCredentials(db)
    if (sealed) console.log(`[startup] sealed the credentials of ${sealed} librar${sealed === 1 ? 'y' : 'ies'}`)
  } catch (err) {
    console.warn('[startup] could not seal stored credentials:', err.message)
  }

  applySecurityPolicy()
  const themeSetting = () => settingsRepo.get(db, 'theme', 'system')
  const background = () => backgroundFor(themeSetting(), nativeTheme.shouldUseDarkColors)

  // The window is not for the life of the process: on macOS closing it leaves
  // the app running, and the Dock opens a new one. Everything that needs the
  // window asks for the current one rather than keeping the first.
  win = createWindow(background())
  const currentWindow = () => (win && !win.isDestroyed() ? win : null)
  registerHandlers(currentWindow, db)

  // On `system`, the OS switching theme under a running app has to move the
  // window's background with it — the renderer follows via matchMedia.
  nativeTheme.on('updated', () => {
    if (themeSetting() === 'system') currentWindow()?.setBackgroundColor(background())
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) win = createWindow(background())
  })
}

// Writes are committed as they happen, so there is nothing to flush on the way
// out — just checkpoint the write-ahead log and let go of the file.
app.on('before-quit', () => {
  try { db?.close() } catch { /* nothing more we can do while exiting */ }
  db = null
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
