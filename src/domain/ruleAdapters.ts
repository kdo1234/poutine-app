import {
  applyGeneratedSaveTransforms,
  generatedCreationDefaults,
  generatedObjectActionState,
  generatedPlatformCapabilities,
  generatedPreviewItems,
  previewMetadataAllows,
  generatedRuleDefinitions,
  type GeneratedObjectActionContext,
  type GeneratedSaveTransformContext,
} from './poutineRules'
import type { ObjectKind, WorkspaceObject } from './types'

export type ObjectActionViewModel = {
  id: string
  label: string
  icon: string
  role?: string
  show: boolean
  enabled: boolean
  disabledReason: string
}

export type ObjectActionContext = GeneratedObjectActionContext & {
  disabledReason?: string
}

/** An object action id's one label (object-actions.yaml), for a surface that shows the action outside an object's action bar. */
export function objectActionLabel(id: string): string {
  const action = generatedRuleDefinitions.objectActions.actions[id]
  if (!action) throw new Error(`object action ${id} is not in object-actions.yaml`)
  return action.label
}

export function getGeneratedObjectActions(kind: ObjectKind, context: ObjectActionContext): ObjectActionViewModel[] {
  const actionIds = generatedRuleDefinitions.objectActions.objects[kind]?.actionBar ?? []
  return actionIds.map((actionId) => objectActionViewModel(actionId, context))
}

export function getGeneratedContextMenuActions(kind: ObjectKind, context: ObjectActionContext): ObjectActionViewModel[] {
  const actionIds = generatedRuleDefinitions.objectActions.objects[kind]?.contextMenu ?? []
  return actionIds.map((actionId) => objectActionViewModel(actionId, context))
}

/** The ids of a kind's context menu (`contextMenu`), or of its chat-linked-object menu (`linkedMenu`). */
export function objectContextMenuActionIds(kind: ObjectKind, placement: 'contextMenu' | 'linkedMenu' = 'contextMenu'): readonly string[] {
  return generatedRuleDefinitions.objectActions.objects[kind]?.[placement] ?? []
}

/** Whether the kind's context menu offers the action (object-actions.yaml): done, urgent, snooze, merge. */
export function objectKindHasContextAction(kind: ObjectKind, actionId: string): boolean {
  return objectContextMenuActionIds(kind).includes(actionId) || objectContextMenuActionIds(kind, 'linkedMenu').includes(actionId)
}

/** A dock row's swipe action ids (`object-actions.yaml` `swipe`, descriptor `[actions] swipe`). */
export function objectSwipeActionIds(kind: ObjectKind): readonly string[] {
  return generatedRuleDefinitions.objectActions.objects[kind]?.swipe ?? []
}

export function getGeneratedPreviewItems(kind: ObjectKind, record: Record<string, unknown>): string[] {
  return generatedPreviewItems(kind, record)
}

export function previewItemAllowed(kind: ObjectKind, record: Record<string, unknown>, id: string): boolean {
  return previewMetadataAllows(kind, record, id)
}

export function getGeneratedPlatformCapabilities(platform: Parameters<typeof generatedPlatformCapabilities>[0]) {
  return generatedPlatformCapabilities(platform)
}

/** Applies the kind's save transforms from the kind file (a no-op for kinds without any). */
export function applyObjectSaveTransforms<T extends WorkspaceObject>(kind: ObjectKind, record: T, context: GeneratedSaveTransformContext): T {
  if (!generatedRuleDefinitions.saveTransforms[kind]?.length) return record
  return applyGeneratedSaveTransforms(kind, record as unknown as Record<string, unknown>, context) as unknown as T
}

export type ChatCreationContext = {
  projectId?: string
  taskId?: string
  transcriptId?: string
}

export function getCreationContextDefaults(
  kind: ObjectKind,
  context: ChatCreationContext,
): Record<string, unknown> {
  const mapping = generatedCreationDefaults.get(kind) ?? {}
  return Object.fromEntries(
    Object.entries(mapping)
      .filter(([, contextField]) => Boolean(context[contextField as keyof ChatCreationContext]))
      .map(([objectField, contextField]) => [objectField, context[contextField as keyof ChatCreationContext]])
  )
}

function objectActionViewModel(actionId: string, context: ObjectActionContext): ObjectActionViewModel {
  const action = generatedRuleDefinitions.objectActions.actions[actionId]
  const state = generatedObjectActionState(actionId, context)
  return {
    id: actionId,
    label: action?.label ?? actionId,
    icon: action?.icon ?? '',
    role: action?.role,
    show: state.show,
    enabled: state.enabled,
    disabledReason: state.enabled ? '' : context.disabledReason ?? '',
  }
}
