/** Main-process browser panel state and history rows. Split out of platformApi.ts: import these types from here, never through a re-export. */

/** Snapshot of a main-process browser view's state, emitted per panel id. */
export type BrowserPanelHostState = {
  panelId: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  faviconUrl: string
  blockedUrl?: string
}

/** A browser panel command's answer (R14): `no-panel` when the panel's view is already gone (a race
 *  with its close), `no-window` when the sender's window is. */
export type BrowserPanelCommandResult = { ok: true } | { ok: false; reason: 'no-window' | 'no-panel' }
/** Find also refuses an empty query. */
export type BrowserFindResult = { ok: true } | { ok: false; reason: 'no-window' | 'no-panel' | 'empty-query' }
/** Navigate also refuses a URL that is not http(s). */
export type BrowserNavigateResult = { ok: true } | { ok: false; reason: 'no-window' | 'no-panel' | 'blocked-url' }

export type BrowserHistoryRow = {
  url: string
  title: string
  visitedAt: string
}
