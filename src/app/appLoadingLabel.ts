import { noVaultSelectedLabel } from '../domain/vaultSelection'

export function appLoadingLabel(c: { tabLayoutPersistenceReady?: boolean; vaultPath?: string; workspaceReady?: boolean }) {
  if (!c.tabLayoutPersistenceReady) return 'Loading app state…'
  if (c.vaultPath && c.vaultPath !== noVaultSelectedLabel && !c.workspaceReady) return 'Loading workspace…'
  return ''
}

/** The app shell's `data-workspace-ready` value: the signal a test waits on (not a sleep) before it acts on the opened workspace. */
export function workspaceReadyAttribute(workspaceReady: boolean | undefined): 'true' | 'false' {
  return workspaceReady ? 'true' : 'false'
}
