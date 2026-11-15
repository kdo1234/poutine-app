import { transcriptRecordForPanel } from '../transcriptPanelRecord'
import { transcriptEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { transcriptListRowMetaItems } from '../listMetaBuilders'
import { joinMeta } from '../uiText'
import { transcriptLengthDurationLabel } from '../../domain/transcriptText'
import { kindUntitledLabel } from '../../domain/kindLabels'
import { calendarReadModelRowsById } from '../calendarReadModelRows'
import { queryTranscriptReadModelRows } from '../transcriptReadModelRows'
import type { LayerHooks } from './kindHooks'
import { transcriptDisplayName, transcriptListTitle } from '../../domain/references'
import { kindNewLabel } from '../../domain/kindLabels'
import { localDateKey } from '../uiText'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'
import { nowDate } from '../../domain/dateKeys'

export const transcriptUiHooks = {
  unsavedAutosaveReady: (transcriptId, ctx) => ctx.recordingStartedTranscriptIds.has(transcriptId),
  relatedDockItem: (transcript, _options, hidden, ctx) => ctx.transcriptDockItem(transcript, hidden),
  calendarEntry: (row, ctx) => {
    const record = ctx.rowsById.transcript.get(row.id)
    if (!record) return null
    const participantRefs = record.participants
      .filter((participant) => participant.exists)
      .map((participant) => ({ id: participant.id, label: participant.name }))
    return {
      id: record.id,
      kind: row.kind,
      date: row.date,
      title: record.name.trim() || kindUntitledLabel('transcript'),
      meta: joinMeta([
        participantRefs.map((participant) => participant.label).join(', '),
        transcriptLengthDurationLabel(record.bodyLength),
      ]),
      metaItems: transcriptListRowMetaItems(record),
      className: 'dock-row-muted-surface',
      pinned: Boolean(record.pinned),
      open: (mode) => ctx.openEntry(row.kind, record.id, mode),
    }
  },
  calendarRowsById: (rows, { view, taskListToday, limit }) => calendarReadModelRowsById(rows, 'transcript', (id) => queryTranscriptReadModelRows(view, {
    today: taskListToday,
    extraFilters: { id, archive: 'withArchived' },
    limit,
  }).rows),
  calendarOrder: () => 2,
  rowDockItem: (row, overrides, ctx) => listRowItem({
    id: row.id,
    title: row.name || row.title,
    excerpt: row.excerpt,
    metaItems: transcriptListRowMetaItems(row, { includeDate: true, hiddenPreviewContext: overrides.hiddenPreviewContext }),
    kind: 'transcript',
    className: 'dock-row-muted-surface',
    selectedId: ctx.selectedObjectIds.transcript,
    contextMenuState: ctx.contextMenuState(row),
    open: (id, mode) => ctx.openObjectKindPanel('transcript', id, mode),
  }, overrides),
  editorState: (record, { deps, view }) => {
    const values = deps.transcriptDraftValuesFor(view)
    return transcriptEditorState(record, { transcriptRecords: deps.records.transcript, draftField: deps.draftField, transcriptProjectDraftValue: values.transcriptProjectDraftValue, transcriptTaskDraftValue: values.transcriptTaskDraftValue })
  },
  panelArg: (id, ctx) => transcriptRecordForPanel(id, { lookup: (key) => ctx.byId.transcript.get(key), draftField: ctx.draftField, hasDraft: ctx.hasDraft }),
} satisfies LayerHooks<'ui', 'transcript'>
export function transcriptPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'transcript' as const
  const record = deps.transcriptRecords.find((item) => item.id === objectId)
  const summary = deps.objectSummary?.(kind, objectId)
  const now = nowDate().toISOString()
  const draftName = deps.draftField(objectId, 'name', record?.name ?? (summary?.kind === kind ? summary.name : '')) as string
  const draftDate = (deps.draftField(objectId, 'date', record?.date ?? (summary?.kind === kind ? summary.date : '')) as string) || record?.date || ''
  if (record || summary?.kind === kind || draftName.trim() || draftDate) {
    return transcriptListTitle({
      id: objectId,
      name: draftName,
      date: draftDate || localDateKey(new Date(record?.createdAt ?? now)),
      participants: record?.participants ?? (summary?.kind === kind ? summary.participants : []),
      transcript: record?.transcript ?? '',
      taskSuggestions: record?.taskSuggestions ?? [],
      createdAt: record?.createdAt ?? summary?.createdAt ?? now,
      updatedAt: record?.updatedAt ?? summary?.updatedAt ?? now,
      pinned: record?.pinned ?? summary?.pinned,
    })
  }
  return kindNewLabel(kind)
}

export function transcriptChatLabel(id: string, fallback: string, byId: { transcript: Map<string, Parameters<typeof transcriptDisplayName>[0]> }): string {
  const record = byId.transcript.get(id)
  return record ? transcriptDisplayName(record) : fallback || id
}
