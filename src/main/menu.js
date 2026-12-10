// The application menu.
//
// With none set, Electron ships its default, which includes Toggle Developer
// Tools and a Reload that, after any accidental navigation, reloads the wrong
// page. This one keeps what a desktop app is expected to have: the Edit menu,
// without which Cmd-C and Cmd-V do nothing in a text field on macOS; zoom;
// the window controls; and a way to report a problem. Reload and the
// developer tools are kept for `npm start` only.
//
// Built as plain data so it can be tested without Electron; `index.js` hands
// it to `Menu.buildFromTemplate`.

const REPO = 'https://github.com/SnailEngineering/snail-wrangler'

function menuTemplate({ appName = 'Snail Wrangler', platform = process.platform, isDev = false, openExternal } = {}) {
  const mac = platform === 'darwin'
  const open = url => () => openExternal?.(url)

  const appMenu = {
    label: appName,
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  }

  const fileMenu = { label: 'File', submenu: [{ role: 'quit' }] }

  const editMenu = {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  }

  const viewMenu = {
    label: 'View',
    submenu: [
      ...(isDev ? [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] : []),
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  }

  const windowMenu = {
    label: 'Window',
    submenu: mac
      ? [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
      : [{ role: 'minimize' }, { role: 'close' }],
  }

  const helpMenu = {
    role: 'help',
    submenu: [
      { label: 'Snail Wrangler on GitHub', click: open(REPO) },
      { label: 'Report a Problem…', click: open(`${REPO}/issues/new`) },
    ],
  }

  return [
    ...(mac ? [appMenu] : [fileMenu]),
    editMenu,
    viewMenu,
    windowMenu,
    helpMenu,
  ]
}

module.exports = { menuTemplate, REPO }
