import { useEffect } from 'react'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import type { PersistedTabLayout, WorkspacePanel } from './types'
import type { VaultRecord } from '../platform/vaultIdentity'

export interface UsePoutineTestBridgeDeps {
  windowId: string
  vaultId: string
  currentVaultRecord: VaultRecord | undefined
  vaultPath: string
  sidebarWidth: number
  workspaceGroupShares: number[]
  activeWorkspaceTabId: string
  activeRightWorkspaceTabIds: string[]
  rightWorkspaceTabGroups: string[][]
  workspacePanels: WorkspacePanel[]
  currentWorkspaceTabLayout: () => PersistedTabLayout
  flushDirtyObjects?: () => void | Promise<void>
}

/**
 * Publishes the `window.poutineTest` bridge used by e2e harnesses during dev
 * and test builds. Extracted from AppShell during wave 10.
 */
export function usePoutineTestBridge(deps: UsePoutineTestBridgeDeps) {
  const {
    windowId, vaultId, currentVaultRecord, vaultPath, sidebarWidth,
    workspaceGroupShares, activeWorkspaceTabId, activeRightWorkspaceTabIds,
    rightWorkspaceTabGroups, workspacePanels, currentWorkspaceTabLayout, flushDirtyObjects,
  } = deps

  useEffect(() => {
    if (!import.meta.env.DEV && import.meta.env.MODE !== 'test') return undefined
    window.poutineTest = {
      getWindowSession: () => {
        const layout = currentWorkspaceTabLayout()
        return {
          windowId,
          vaultId,
          vaultPath: currentVaultRecord?.path ?? (vaultPath === noVaultSelectedLabel ? '' : vaultPath),
          sidebarWidth,
          groups: [
            {
              id: 'group_1',
              width: workspaceGroupShares[0] ?? 100,
              activeTabId: activeWorkspaceTabId,
              tabs: layout.workspacePanels
                .filter((panel) => !layout.rightWorkspaceTabGroups.flat().includes(panel.id))
                .map((panel) => ({ id: panel.id, type: panel.type, objectId: panel.id })),
            },
            ...layout.rightWorkspaceTabGroups.map((group, index) => ({
              id: `group_${index + 2}`,
              width: workspaceGroupShares[index + 1] ?? 100,
              activeTabId: activeRightWorkspaceTabIds[index] ?? '',
              tabs: group.map((id) => {
                const panel = layout.workspacePanels.find((item) => item.id === id)
                return { id, type: panel?.type ?? 'unknown', objectId: id }
              }),
            })),
          ],
        }
      },
      ...(flushDirtyObjects ? { flushDirtyObjects } : {}),
    }
    return () => {
      if (window.poutineTest?.getWindowSession) delete window.poutineTest
    }
  }, [activeRightWorkspaceTabIds, activeWorkspaceTabId, currentVaultRecord?.path, flushDirtyObjects, sidebarWidth, vaultId, vaultPath, windowId, workspaceGroupShares, workspacePanels, rightWorkspaceTabGroups, currentWorkspaceTabLayout])
}
