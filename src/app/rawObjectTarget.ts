import { objectKindDisplayName } from '../domain/objectKindConfig'
import { objectKindForPanel, objectPanelObjectId } from '../platform/objectPanelIdentity'
import { rawObjectSourceId } from './rawPanelSource'
import type { ObjectKind } from '../domain/types'
import type { WorkspacePanel } from './types'

/**
 * The vault object an open panel shows, as the raw-text, history, copy-id and pin
 * commands need it (KIND-2: one schema-driven path for every object kind).
 */
export type RawObjectTarget = {
  kind: ObjectKind
  /** The object id; '' for a person or project panel whose object is not saved yet. */
  id: string
  title: string
  /** Absolute vault path of the object's file ('' without a vault or an id); Raw and history read it (SD5). */
  filePath: string
}

export interface RawObjectTargetDeps {
  workspacePanelTitle: (panel: WorkspacePanel) => string | undefined
  rawPathForObject: (kind: ObjectKind, id: string) => string
}

/** The raw object target of an object panel, or null for a panel that shows no vault object. */
export function rawObjectTargetForPanel(panel: WorkspacePanel, deps: RawObjectTargetDeps): RawObjectTarget | null {
  const kind = objectKindForPanel(panel)
  if (!kind) return null
  const id = objectPanelObjectId(panel) ?? ''
  return {
    kind,
    id,
    title: deps.workspacePanelTitle(panel) || objectKindDisplayName(kind),
    filePath: deps.rawPathForObject(kind, id),
  }
}

export interface RawPanelActionDeps extends RawObjectTargetDeps {
  openRawObjectText: (title: string, sourceId: string, filePath: string) => void
  openRawChatPanel: (chatId: string, title: string) => void | Promise<void>
}

/** The registry's `raw` action ("Raw file", object-actions.yaml) for a tab: every object kind plus chats; null otherwise. */
export function rawPanelActionForPanel(panel: WorkspacePanel, deps: RawPanelActionDeps): { onClick: () => void } | null {
  if (panel.type === 'chat') {
    return { onClick: () => void deps.openRawChatPanel(panel.chatId, deps.workspacePanelTitle(panel) ?? panel.chatId) }
  }
  const target = rawObjectTargetForPanel(panel, deps)
  if (!target) return null
  return {
    onClick: () => deps.openRawObjectText(`Raw ${target.title}`, rawObjectSourceId(target.kind, target.id), target.filePath),
  }
}
