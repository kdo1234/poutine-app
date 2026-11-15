import { paperEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { paperListTitle } from '../../domain/references'
import { paperListRowMetaItems } from '../listMetaBuilders'
import { joinMeta } from '../uiText'
import { kindUntitledLabel } from '../../domain/kindLabels'
import { calendarReadModelRowsById } from '../calendarReadModelRows'
import { queryPaperReadModelRows } from '../paperReadModelRows'
import type { LayerHooks } from './kindHooks'
import { recordWithDefaults } from '../../domain/newRecord'
import { localDateKey } from '../uiText'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'
import { nowDate } from '../../domain/dateKeys'

export const paperUiHooks = {
  calendarEntry: (row, ctx) => {
    const record = ctx.rowsById.paper.get(row.id)
    if (!record) return null
    return {
      id: record.id,
      kind: row.kind,
      date: row.date,
      title: record.name.trim() || kindUntitledLabel('paper'),
      meta: joinMeta([
        record.project?.exists ? record.project.name : '',
        record.task?.exists ? record.task.name : '',
        record.participants.filter((participant) => participant.exists).map((participant) => participant.name).join(', '),
      ]),
      metaItems: paperListRowMetaItems(record),
      className: 'dock-row-muted-surface',
      pinned: Boolean(record.pinned),
      open: (mode) => ctx.openEntry(row.kind, record.id, mode),
    }
  },
  calendarRowsById: (rows, { view, taskListToday, limit }) => calendarReadModelRowsById(rows, 'paper', (id) => queryPaperReadModelRows(view, {
    today: taskListToday,
    extraFilters: { id, archive: 'withArchived' },
    limit,
  }).rows),
  calendarOrder: () => 4,
  rowDockItem: (row, overrides, ctx) => listRowItem({
    id: row.id,
    title: paperListTitle(row),
    metaItems: paperListRowMetaItems(row, { hiddenPreviewContext: overrides.hiddenPreviewContext }),
    kind: 'paper',
    className: 'page-list-row',
    selectedId: ctx.selectedObjectIds.paper,
    contextMenuState: ctx.contextMenuState(row),
    open: (id, mode) => ctx.openObjectKindPanel('paper', id, mode),
  }, overrides),
  editorState: (record, { deps }) => paperEditorState(record, { paperRecords: deps.records.paper, draftField: deps.draftField }),
} satisfies LayerHooks<'ui', 'paper'>
export function paperPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'paper' as const
  const page = deps.paperById.get(objectId)
  const now = nowDate().toISOString()
  const summary = deps.objectSummary?.(kind, objectId)
  const record = page ?? recordWithDefaults(kind, {
    id: objectId,
    date: summary?.kind === kind ? summary.date : localDateKey(),
    name: summary?.kind === kind ? summary.name : '',
    participants: [],
    rows: [],
    createdAt: summary?.createdAt ?? now,
    updatedAt: summary?.updatedAt ?? now,
  })
  return paperListTitle({
    ...record,
    date: (deps.draftField(objectId, 'date', record.date) as string) || record.date,
    name: deps.draftField(objectId, 'name', record.name) as string,
  })
}

export function paperChatLabel(id: string, fallback: string, byId: { paper: Map<string, { date: string; name: string }> }): string {
  const record = byId.paper.get(id)
  return record ? paperListTitle(record) : fallback || id
}
