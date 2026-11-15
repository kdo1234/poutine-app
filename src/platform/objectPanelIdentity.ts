import type { WorkspacePanel } from './workspacePanel'
import { isObjectKind, objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'

/** Panel types that map 1:1 to a vault object kind. */
export type ObjectWorkspacePanel = Extract<WorkspacePanel, { type: ObjectKind }>

export const objectPanelKinds = objectKinds

export function isObjectWorkspacePanel(panel: WorkspacePanel): panel is ObjectWorkspacePanel {
  return isObjectKind(panel.type)
}

export function objectKindForPanel(panel: WorkspacePanel): ObjectKind | undefined {
  return isObjectWorkspacePanel(panel) ? panel.type : undefined
}

export function objectPanelIdKey(kind: ObjectKind): `${ObjectKind}Id` {
  return `${kind}Id`
}

/** The vault object id a panel targets, or null for non-object panels. */
export function objectPanelObjectId(panel: WorkspacePanel): string | null {
  if (!isObjectWorkspacePanel(panel)) return null
  const value = (panel as unknown as Record<string, unknown>)[objectPanelIdKey(panel.type)]
  return typeof value === 'string' ? value : null
}
