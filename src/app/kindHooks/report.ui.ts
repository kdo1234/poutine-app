import { reportEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { formatLocalDate } from '../../domain/dateDisplay'
import { referencePreviewLabel } from '../../domain/liveObjectLabel'
import { objectRowTitle } from '../../domain/objectTitles'
import { reportRoutineMetaLabel } from '../../domain/routineDelete'
import type { LayerHooks } from './kindHooks'
import { kindNewLabel } from '../../domain/kindLabels'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'

export const reportUiHooks = {
  rowDockItem: (row, overrides, ctx) => {
    const routineLabel = row.routine?.exists
      ? referencePreviewLabel(row.routine, 'Routine')
      : reportRoutineMetaLabel(row.routineId, row.routine)
    return listRowItem({
      id: row.id,
      title: objectRowTitle('report', row),
      metaItems: [
        ...(row.pinned ? [{ id: 'pinned', label: 'Pinned', tone: 'muted' as const }] : []),
        ...(row.status === 'error' ? [{ id: 'status', label: 'Error', tone: 'urgent' as const }] : []),
        ...(row.generatedAt ? [{ id: 'generatedAt', label: formatLocalDate(row.generatedAt, 'dateTime'), tone: 'muted' as const }] : []),
        ...(routineLabel ? [{ id: 'routine', label: routineLabel, tone: 'muted' as const }] : []),
      ],
      kind: 'report',
      selectedId: ctx.selectedObjectIds.report,
      contextMenuState: ctx.contextMenuState(row),
      open: (id, mode) => ctx.openObjectKindPanel('report', id, mode),
    }, overrides)
  },
  editorState: (record, { deps }) => reportEditorState(record, { reportRecords: deps.records.report, draftField: deps.draftField }),
} satisfies LayerHooks<'ui', 'report'>
export function reportPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'report' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return (deps.draftField(objectId, 'title', '') as string) || (summary?.kind === kind ? summary.title : '') || kindNewLabel(kind)
}

export function reportChatLabel(id: string, fallback: string, byId: { report: Map<string, { title?: string }> }): string {
  return byId.report.get(id)?.title || fallback || id
}
