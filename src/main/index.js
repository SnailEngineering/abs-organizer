const { app, BrowserWindow, session, shell } = require('electron')
const path = require('path')
const { registerHandlers } = require('./ipc')
const metadataCache = require('./metadata-cache')
const { migrateLegacyUserData } = require('./user-data-migration')

const isDev = !app.isPackaged
const DEV_ORIGIN = 'http://localhost:5173'

// Cover art comes from Audible's image CDN; everything else the renderer needs
// is bundled. Network calls all happen in the main process, so the renderer
// has no reason to reach anywhere else.
const IMAGE_HOSTS = 'https://m.media-amazon.com https://*.media-amazon.com https://*.ssl-images-amazon.com'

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

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0f0f1a',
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
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = isDev ? url.startsWith(DEV_ORIGIN) : url.startsWith('file://')
    if (!allowed) event.preventDefault()
  })

  if (isDev) {
    win.loadURL(DEV_ORIGIN)
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(path.join(__dirname, '../../dist/index.html'))
  }

  return win
}

app.whenReady().then(() => {
  // Before anything reads settings or the cache: if this install used to be
  // ABS Organizer, bring its data across to the renamed directory.
  const migration = migrateLegacyUserData(app.getPath('userData'))
  if (migration.copied?.length) console.log(`[userdata] copied from ${migration.source}: ${migration.copied.join(', ')}`)
  if (migration.failed?.length) console.warn('[userdata] migration incomplete, will retry next launch:', migration.failed)

  applySecurityPolicy()
  const win = createWindow()
  registerHandlers(win)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Anything the cache has not written yet is worth a final flush on the way
// out — quitting mid-scan should not throw away lookups already paid for.
app.on('before-quit', () => {
  try { metadataCache.save() } catch { /* nothing more we can do while exiting */ }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
