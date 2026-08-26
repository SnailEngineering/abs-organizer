import { useState, useEffect, useCallback } from 'react'
import { resolveTheme } from '../shared/theme.mjs'

// The setting is `system | light | dark`; what lands on <html data-theme> is
// only ever `light` or `dark`. `system` is stored as `system` rather than as
// whatever the OS happened to be when it was chosen, so the app keeps
// following the OS afterwards.
export default function useTheme() {
  const [theme, setTheme] = useState('system')

  useEffect(() => {
    window.electron.getSettings().then(s => setTheme(s?.theme ?? 'system'))
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { document.documentElement.dataset.theme = resolveTheme(theme, media.matches) }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  const changeTheme = useCallback(next => {
    setTheme(next)
    // The main process keeps the window's own background colour in step, which
    // is what paints before the renderer's first frame.
    window.electron.saveSettings({ theme: next })
  }, [])

  return [theme, changeTheme]
}
