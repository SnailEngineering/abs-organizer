// The one place the app decides what "light" and "dark" mean.
//
// Both processes need this and neither can ask the other in time: the renderer
// paints with it, and the main process has to hand `backgroundColor` to the
// BrowserWindow before any window exists to ask. A mismatch between the two is
// exactly the white flash on launch this is here to avoid.

export const THEMES = ['system', 'light', 'dark']

// `--bg` from index.css, per theme. Kept in step with it by hand; there are
// two values and they are the first line of each token block.
export const BACKGROUND = {
  dark: '#0f0f1a',
  light: '#f7f7fb',
}

// `system` is not a theme, it is a deferral. Resolve it against whatever the
// asking side knows about the OS, and store the deferral rather than its
// answer so the app follows the OS when it changes.
export function resolveTheme(setting, prefersDark) {
  if (setting === 'light' || setting === 'dark') return setting
  return prefersDark ? 'dark' : 'light'
}

export function backgroundFor(setting, prefersDark) {
  return BACKGROUND[resolveTheme(setting, prefersDark)]
}
