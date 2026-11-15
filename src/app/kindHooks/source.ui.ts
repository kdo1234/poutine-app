import { sourceEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { sourceDisplayTitle } from '../../domain/sources'
import { sourceListRowMetaItems } from '../listMetaBuilders'
import { chatReadModelRowById } from '../chatReadModelRows'
import type { LayerHooks } from './kindHooks'
import { kindNewLabel } from '../../domain/kindLabels'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'

export const sourceUiHooks = {
  rowDockItem: (row, overrides, ctx) => listRowItem({
    id: row.id,
    title: sourceDisplayTitle(row),
    metaItems: sourceListRowMetaItems(row, row.chatId ? chatReadModelRowById(ctx.readModel, row.chatId)?.title : undefined),
    kind: 'source',
    className: 'document-list-row',
    selectedId: ctx.selectedObjectIds.source,
    contextMenuState: ctx.contextMenuState(row),
    open: (id, mode) => ctx.openObjectKindPanel('source', id, mode),
  }, overrides),
  editorState: (record, { deps }) => sourceEditorState(record, { sourceRecords: deps.records.source, draftField: deps.draftField }),
} satisfies LayerHooks<'ui', 'source'>
export function sourcePanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'source' as const
  const document = deps.sourceById.get(objectId)
  const summary = deps.objectSummary?.(kind, objectId)
  const draftName = deps.draftField(objectId, 'name', document?.name ?? (summary?.kind === kind ? summary.name : '')) as string
  if (document) return sourceDisplayTitle({ ...document, name: draftName || document.name })
  if (summary?.kind === kind) return sourceDisplayTitle({ name: draftName || summary.name, uri: summary.uri })
  return draftName || kindNewLabel(kind)
}

export function sourceChatLabel(id: string, fallback: string, byId: { source: Map<string, Parameters<typeof sourceDisplayTitle>[0]> }): string {
  const record = byId.source.get(id)
  return record ? sourceDisplayTitle(record) : fallback || id
}
