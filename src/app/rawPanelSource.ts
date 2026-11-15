import { isObjectKind, objectKindForId } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import type { WorkspacePanel } from './types'

/** The source of an unsaved object's raw panel: `new-<kind>` (it has no id yet). */
const unsavedSourcePrefix = 'new-'

/**
 * The one identity of a raw panel that shows a vault object (every caller opens it with
 * this, every reader parses it with `rawPanelSourceObject`): the object's id, whose kind
 * comes from the kind config's id prefix (KIND-2), or `new-<kind>` while it has none.
 * Raw file, chat and JSON panels use their own `file:`, `chat:` and `json:` sources.
 */
export function rawObjectSourceId(kind: ObjectKind, id: string): string {
  return id || `${unsavedSourcePrefix}${kind}`
}

/** The vault object a raw panel shows (`id` '' while unsaved), or null for a raw file, chat or JSON panel. */
function rawPanelSourceObject(sourceId: string): { kind: ObjectKind; id: string } | null {
  const id = sourceId.trim()
  const kind = objectKindForId(id)
  if (kind) return { kind, id }
  const unsavedKind = id.startsWith(unsavedSourcePrefix) ? id.slice(unsavedSourcePrefix.length) : ''
  return isObjectKind(unsavedKind) ? { kind: unsavedKind, id: '' } : null
}

/** Whether a raw panel shows a vault object (it belongs to the vault it was opened in). */
export function isRawObjectPanel(panel: WorkspacePanel): boolean {
  return panel.type === 'raw' && rawPanelSourceObject(panel.sourceId) !== null
}

/** What a read-only raw panel shows for a file that is not on disk (an object not saved yet). */
export const rawNoFileText = 'No file on disk yet.'

/**
 * The file whose bytes a raw panel shows, read from disk when the panel opens (SD5): a saved
 * object's file (from its id, so a tab restored without a path still finds it), or a raw file
 * panel's own file. Null for a panel that shows captured text (a chat, a JSON value, a conflict
 * copy's remote side, an object not saved yet).
 */
export function rawPanelDiskPath(panel: Extract<WorkspacePanel, { type: 'raw' }>, rawPathForObject: (kind: ObjectKind, id: string) => string): string | null {
  const source = rawPanelSourceObject(panel.sourceId)
  if (source) return (source.id && rawPathForObject(source.kind, source.id)) || null
  const filePath = panel.filePath ?? ''
  return filePath && panel.sourceId === `file:${filePath}` ? filePath : null
}
