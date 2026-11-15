/** Window identity and per-window session saves (tab layout, mounted vaults). Split out of platformApi.ts: import these types from here, never through a re-export. */

import type { PersistedTabLayout, SavedWindowSidebar } from './workspacePanel'

export type PlatformWindowIdentity = {
  windowId: string
  sceneId?: string
  platform: 'electron' | 'ios'
}

export type SaveWindowTabLayoutRequest = {
  sessionId: string
  vaultId: string
  layout: PersistedTabLayout
  /** The window's sidebar (Y7); left out, the saved one stays (an iPad compact window's is forced). */
  sidebar?: SavedWindowSidebar
}

/** The window's mounted vault set, primary first (multi-vault M2). */
export type SaveWindowMountedVaultsRequest = {
  sessionId: string
  vaultIds: string[]
  /** Registry records for vaults in the set that are not known yet (mounted from the chooser); written in the same update. */
  vaults?: Array<{ id: string; name: string; path: string }>
}

/** Settings → Reset view state: the device defaults plus the reset tab layout (the kept Settings tab), saved for the sender window. */
export type ResetViewStateRequest = {
  layoutDensity: string
  fontScalePercent: number
  workspaceSplitPercent: number
  layout: PersistedTabLayout
}

/** A save that cannot be made (a bad request, a settings write that failed) rejects with its cause. */
export type SaveWindowTabLayoutResult = { ok: true }
