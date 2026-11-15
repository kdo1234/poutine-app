import { personEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { personListRowMetaItems } from '../listMetaBuilders'
import { personReferenceOverView } from '../personDirectory'
import type { LayerHooks } from './kindHooks'
import { kindNewLabel } from '../../domain/kindLabels'
import { personDisplayName } from '../appHelpers'
import type { WorkspacePanel } from '../types'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'

export const personUiHooks = {
  // A person row takes no overrides.
  rowDockItem: (row, _overrides, ctx) => listRowItem({
    id: row.id,
    title: row.name,
    metaItems: personListRowMetaItems(row),
    kind: 'person',
    selectedId: ctx.selectedObjectIds.person,
    contextMenuState: ctx.contextMenuState(row),
    open: (id, mode) => ctx.openObjectKindPanel('person', id, mode),
  }),
  editorState: (personId, { deps }) => personEditorState(personId, { personRecords: deps.records.person, draftField: deps.draftField }),
  panelArg: (id) => id,
  recordChooser: (view, text, options) => {
    const resolution = personReferenceOverView(view, text, { personRecords: options.personRecords, currentUserId: options.currentUserId })
    if (resolution.id) return { status: 'resolved', id: resolution.id }
    return resolution.ambiguousIds?.length ? { status: 'ambiguous', ids: resolution.ambiguousIds } : { status: 'none' }
  },
} satisfies LayerHooks<'ui', 'person'>
export function personPanelTitle(objectId: string, panel: Extract<WorkspacePanel, { type: 'person' }>, deps: WorkspacePanelTitleDeps): string {
  const kind = 'person' as const
  const summary = deps.objectSummary?.(kind, objectId)
  const summaryName = summary?.kind === kind ? personDisplayName(summary) : ''
  return deps.panelPersonName(panel) || summaryName || (deps.personRecords.find((item) => item.id === objectId) ? deps.personReferenceLabel(objectId) : kindNewLabel(kind))
}

export function personChatLabel(id: string, fallback: string, byId: { person: Map<string, Parameters<typeof personDisplayName>[0]> }): string {
  const person = byId.person.get(id)
  return person ? personDisplayName(person) : fallback || id
}
