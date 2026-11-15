/**
 * Browser panel host lifecycle (docs/in-app-browser-design.md): mount/unmount
 * of the BrowserPanel component maps to show/hide of the main-process view;
 * DESTRUCTION happens only when the panel id leaves the workspace panel list.
 * This module computes that diff so the AppShell effect stays trivial.
 */
import { useEffect, useRef } from 'react'
import { platformMethod } from '../platform/platformApi'
import type { WorkspacePanel } from './types'

export function browserPanelIds(panels: readonly WorkspacePanel[]): string[] {
  return panels.filter((panel) => panel.type === 'browser').map((panel) => panel.id)
}

/** Browser panel ids present in `previous` but gone from `current` — destroy these views. */
export function removedBrowserPanelIds(
  previous: readonly WorkspacePanel[],
  current: readonly WorkspacePanel[],
): string[] {
  const currentIds = new Set(browserPanelIds(current))
  return browserPanelIds(previous).filter((id) => !currentIds.has(id))
}

/** Destroys a browser panel's main-process view once its panel id leaves the panel list (APP-1: out of the app shell). */
export function useBrowserPanelHostLifecycle(workspacePanels: readonly WorkspacePanel[]) {
  const previousBrowserPanelsRef = useRef(workspacePanels)
  useEffect(() => {
    const removed = removedBrowserPanelIds(previousBrowserPanelsRef.current, workspacePanels)
    previousBrowserPanelsRef.current = workspacePanels
    for (const panelId of removed) void platformMethod('browserDestroy')?.(panelId)
  }, [workspacePanels])
}
