import { useEffect, useRef, useState } from 'react'
import { resolveThemePreference } from '../app/appState'
import type { AppTheme, AppThemePreference } from '../app/types'

export function currentSystemTheme(): AppTheme {
  const query = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined
  return query?.matches ? 'dark' : 'light'
}

/** Sets the theme the :root tokens read (`<html data-theme>`). */
export function applyDocumentTheme(theme: AppTheme): void {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = theme
}

export function useTheme() {
  const themeChangedBeforeSettingsLoadRef = useRef(false)
  const [theme, setTheme] = useState<AppThemePreference>('system')
  const [systemTheme, setSystemTheme] = useState<AppTheme>(() => currentSystemTheme())

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!query) return undefined
    const apply = () => setSystemTheme(query.matches ? 'dark' : 'light')
    apply()
    query.addEventListener?.('change', apply)
    return () => query.removeEventListener?.('change', apply)
  }, [])

  const resolvedTheme = resolveThemePreference(theme, systemTheme)

  // SM4: the :root tokens (src/index.css) follow the app theme on <html>.
  useEffect(() => {
    applyDocumentTheme(resolvedTheme)
  }, [resolvedTheme])

  return { theme, setTheme, resolvedTheme, themeChangedBeforeSettingsLoadRef }
}
