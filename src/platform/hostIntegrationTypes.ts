/** Mac host integration results: security posture, browser and share extension installers. Split out of platformApi.ts: import these types from here, never through a re-export. */

/** One system-wide shortcut main tried to register (L1964): false when another app holds the keys. */
export type GlobalShortcutStatus = { id: string; label: string; accelerator: string; registered: boolean }

export type SecurityPostureResult =
  | {
    ok: true
    platform: string
    fileVault: 'on' | 'off' | 'unknown'
    fileVaultDetail: string
    vaultPath: string
    vaultVolume: { known: boolean; encrypted?: boolean; internal?: boolean; volumeName?: string }
  }
  | { ok: false; reason: 'posture-failed' }

export type BrowserExtensionStatus = {
  latestVersion: string
  /** The port the app's clip server is bound to, or null when it serves none (a test launch asks for port 0, so the OS picks it). */
  clipServerPort?: number | null
  browsers: Array<{ browser: 'chrome' | 'safari'; installed: boolean; version: string; needsUpdate: boolean }>
}
export type BrowserExtensionBrowser = BrowserExtensionStatus['browsers'][number]['browser']
export type BrowserExtensionFailureReason = 'mac-share-unsupported' | 'safari-unsupported' | 'chrome-manifest-missing' | 'safari-manifest-missing'

export type BrowserExtensionInstallerResult = {
  ok: boolean
  reason?: BrowserExtensionFailureReason
  title?: string
  message?: string
  browser?: BrowserExtensionBrowser
  extensionPath?: string
  openLabel?: string
  steps?: string[]
}
export type MacShareExtensionStatus = {
  available: boolean
  registered: boolean
  enabled: boolean
  extensionPath?: string
  reason?: string
}
/** The browser extension installer's result without the browser: the same fields, one definition. */
export type MacShareExtensionInstallerResult = Omit<BrowserExtensionInstallerResult, 'browser'>

