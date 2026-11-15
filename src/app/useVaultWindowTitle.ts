import { useEffect } from 'react'

const appName = 'Poutine'

/** Window title for the open vault ("Family — Poutine", "Family +1 — Poutine" with one more mounted); the app name alone without one. */
export function vaultWindowTitle(vaultName: string, otherMountedCount = 0): string {
  const name = vaultName.trim()
  if (!name) return appName
  return otherMountedCount > 0 ? `${name} +${otherMountedCount} — ${appName}` : `${name} — ${appName}`
}

/**
 * Keeps `document.title` — which Electron mirrors into the window title bar
 * and Mission Control / Window menu — naming the open vault.
 */
export function useVaultWindowTitle(vaultName: string, otherMountedCount = 0) {
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.title = vaultWindowTitle(vaultName, otherMountedCount)
  }, [otherMountedCount, vaultName])
}
