import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { ObjectEditorState } from '../app/types'
import type { ObjectHeaderActionsOptions } from './panelComposition'
import { objectKindDisplayName } from '../domain/objectKindConfig'
import { rawObjectSourceId } from '../app/rawPanelSource'

export function fileBackedObjectHeaderActions(
  kind: ObjectKind,
  record: WorkspaceObject,
  title: string,
  state: ObjectEditorState,
  saved: boolean,
  mutationReady: boolean,
  rawPathForObject: (kind: ObjectKind, id: string) => string,
  openRawObjectText: (title: string, id: string, path: string) => void,
  save: () => unknown,
  invalidate: () => void,
  toggleObjectPinned: (kind: ObjectKind, id: string) => void,
  toggleObjectArchived: (kind: ObjectKind, id: string) => void,
): ObjectHeaderActionsOptions {
  const rawPath = () => rawPathForObject(kind, record.id)
  return {
    kind,
    objectKey: record.id,
    record,
    // The cached copy already holds the last save (every kind's write caches it): dropping
    // it first would reload the file while this write is still queued.
    save: () => {
      if (!mutationReady) return
      return save()
    },
    state,
    saved,
    history: { id: record.id, title, filePath: rawPath() },
    raw: {
      onClick: () => openRawObjectText(`Raw ${title}`, rawObjectSourceId(kind, record.id), rawPath()),
    },
    objectId: { label: objectKindDisplayName(kind), value: record.id, title },
    pinned: record.pinned,
    onTogglePinned: () => {
      if (!mutationReady) return
      invalidate()
      toggleObjectPinned(kind, record.id)
    },
    archived: record.archived,
    onToggleArchived: () => {
      if (!mutationReady) return
      invalidate()
      toggleObjectArchived(kind, record.id)
    },
  }
}
