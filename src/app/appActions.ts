import { passNoteOpenLine } from './noteLineHighlight'
import type { ObjectReferenceKind, ObjectReferenceResolverInput } from '../domain/objectReferences'
import { normalizeObjectReferenceId, objectReferenceKindFromId, resolveObjectReference } from '../domain/objectReferences'
import { generatedSidebarItems } from '../domain/poutineRules'
import { isObjectKind, objectKindForNewAction } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import type { TaskEvalViewerTab, WorkspaceOpenMode, WorkspaceSection } from './types'

export type AppAction =
  | { type: 'open-list'; section: WorkspaceSection; mode?: WorkspaceOpenMode }
  | { type: 'open-object'; kind: ObjectReferenceKind; id: string; mode?: WorkspaceOpenMode; vaultId?: string }
  | { type: 'new-object'; kind: ObjectKind | 'chat'; mode?: WorkspaceOpenMode; name?: string }
  | { type: 'open-utility'; utility: string; mode?: WorkspaceOpenMode }
  | { type: 'open-eval'; evalTab: TaskEvalViewerTab; mode?: WorkspaceOpenMode }
  | { type: 'open-browser'; url?: string; mode?: WorkspaceOpenMode }
  | { type: 'toggle-alerts' }

export const AppAction = {
  openList(section: WorkspaceSection, mode?: WorkspaceOpenMode): AppAction {
    return { type: 'open-list', section, mode }
  },
  openObject(kind: ObjectReferenceKind, id: string, mode?: WorkspaceOpenMode, vaultId?: string): AppAction {
    return { type: 'open-object', kind, id, mode, ...(vaultId ? { vaultId } : {}) }
  },
  newObject(kind: ObjectKind | 'chat', mode?: WorkspaceOpenMode, name?: string): AppAction {
    return { type: 'new-object', kind, mode, ...(name ? { name } : {}) }
  },
  openUtility(utility: string, mode?: WorkspaceOpenMode): AppAction {
    return { type: 'open-utility', utility, mode }
  },
  openEval(evalTab: TaskEvalViewerTab, mode?: WorkspaceOpenMode): AppAction {
    return { type: 'open-eval', evalTab, mode }
  },
  openBrowser(url?: string, mode?: WorkspaceOpenMode): AppAction {
    return { type: 'open-browser', ...(url ? { url } : {}), mode }
  },
  toggleAlerts(): AppAction {
    return { type: 'toggle-alerts' }
  },
}

export function appActionForCommandId(commandId: string, mode?: WorkspaceOpenMode): AppAction | null {
  if (commandId === 'new.chat') return AppAction.newObject('chat', mode)

  const newObjectKind = objectKindForNewAction(commandId)
  if (newObjectKind) return AppAction.newObject(newObjectKind, mode)

  const listItem = generatedSidebarItems.find((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'objectList' }> => item.kind === 'objectList' && item.actionId === commandId)
  if (listItem) return AppAction.openList(listItem.section as WorkspaceSection, mode)

  const utilityItem = generatedSidebarItems.find((item) => item.kind === 'utility' && item.actionId === commandId)
  if (utilityItem && 'view' in utilityItem && utilityItem.view) return AppAction.openUtility(utilityItem.view, mode)

  const evalItem = generatedSidebarItems.find((item) => item.kind === 'eval' && item.actionId === commandId)
  if (evalItem && 'view' in evalItem && evalItem.view) return AppAction.openEval(evalItem.view as TaskEvalViewerTab, mode)

  if (commandId === 'toggle.alerts') return AppAction.toggleAlerts()

  return null
}

export type ObjectReferenceOpenRequest = string | {
  kind?: ObjectReferenceKind
  id: string
  mode?: WorkspaceOpenMode
  /**
   * Owning vault (Phase 8 D3). Vault scope is an app-layer dimension:
   * `poutine://object/` URIs stay vault-agnostic in stored content, so
   * callers that have a row pass its vaultId here; bare-URI callers omit it
   * and the open resolves in the window's mounted vault.
   */
  vaultId?: string
  /** First stored body line to mark when this open is "Show in note". Not saved. */
  highlightLine?: number
}

export type ObjectReferenceOpenHandlers = {
  openDay: (id: string, mode?: WorkspaceOpenMode, vaultId?: string) => void
  openChat: (id: string, mode?: WorkspaceOpenMode, vaultId?: string) => void
  openObjectKind: (kind: ObjectKind, id: string, mode?: WorkspaceOpenMode) => void
}

const nonObjectOpenHandlerKeys = {
  day: 'openDay',
  chat: 'openChat',
} as const satisfies Record<Exclude<ObjectReferenceKind, ObjectKind>, 'openDay' | 'openChat'>

export function openObjectReference(
  reference: ObjectReferenceOpenRequest,
  input: ObjectReferenceResolverInput,
  handlers: ObjectReferenceOpenHandlers,
  mode?: WorkspaceOpenMode,
) {
  const id = normalizeObjectReferenceId(typeof reference === 'string' ? reference : reference.id)
  const kind = typeof reference === 'string' ? undefined : reference.kind
  // An id of no known kind is not a task (C3). A caller that names a kind is honoured.
  if (!kind && !objectReferenceKindFromId(id)) return
  const openMode = typeof reference === 'string' ? mode : reference.mode ?? mode
  const vaultId = typeof reference === 'string' ? undefined : reference.vaultId
  const lineIndex = typeof reference === 'string' ? undefined : reference.highlightLine
  const resolved = resolveObjectReference({ kind, id }, input)
  // Only "Show in note" asks for a line. The open owner reads this in the same turn.
  if (lineIndex !== undefined) passNoteOpenLine(resolved.id, lineIndex)
  if (isObjectKind(resolved.kind)) {
    handlers.openObjectKind(resolved.kind, resolved.id, openMode)
    return
  }
  handlers[nonObjectOpenHandlerKeys[resolved.kind]](resolved.id, openMode, vaultId)
}
