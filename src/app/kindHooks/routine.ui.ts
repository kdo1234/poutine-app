import { routineEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { objectRowTitle } from '../../domain/objectTitles'
import type { LayerHooks } from './kindHooks'
import { kindNewLabel } from '../../domain/kindLabels'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'

export const routineUiHooks = {
  rowDockItem: (row, overrides, ctx) => listRowItem({
    id: row.id,
    title: objectRowTitle('routine', { id: row.id, title: row.name }),
    metaItems: [
      ...(row.pinned ? [{ id: 'pinned', label: 'Pinned', tone: 'muted' as const }] : []),
      { id: 'cron', label: row.cron, tone: 'muted' as const },
      ...(row.enabled ? [] : [{ id: 'disabled', label: 'Disabled', tone: 'muted' as const }]),
    ],
    kind: 'routine',
    selectedId: ctx.selectedObjectIds.routine,
    contextMenuState: ctx.contextMenuState(row),
    open: (id, mode) => ctx.openObjectKindPanel('routine', id, mode),
  }, overrides),
  editorState: (record, { deps }) => routineEditorState(record, { routineRecords: deps.records.routine, draftField: deps.draftField }),
} satisfies LayerHooks<'ui', 'routine'>
export function routinePanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'routine' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return (deps.draftField(objectId, 'name', '') as string) || (summary?.kind === kind ? summary.name : '') || kindNewLabel(kind)
}

export function routineChatLabel(id: string, fallback: string, byId: { routine: Map<string, { name?: string }> }): string {
  return byId.routine.get(id)?.name || fallback || id
}
