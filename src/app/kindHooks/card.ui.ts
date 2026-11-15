import { cardEditorState } from '../../domain/objectEditorState'
import { listRowItem } from '../../components/dockItem'
import { objectRowTitle } from '../../domain/objectTitles'
import type { LayerHooks } from './kindHooks'
import { cardDisplayTitle } from '../../domain/cards'
import { kindNewLabel } from '../../domain/kindLabels'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'

export const cardUiHooks = {
  rowDockItem: (row, overrides, ctx) => listRowItem({
    id: row.id,
    title: objectRowTitle('card', row),
    metaItems: [
      ...(row.pinned ? [{ id: 'pinned', label: 'Pinned', tone: 'muted' as const }] : []),
      ...(row.dueDate ? [{ id: 'dueDate', label: `Due ${row.dueDate}`, tone: 'muted' as const }] : []),
      ...(row.suspended ? [{ id: 'suspended', label: 'Suspended', tone: 'muted' as const }] : []),
    ],
    kind: 'card',
    selectedId: ctx.selectedObjectIds.card,
    contextMenuState: ctx.contextMenuState(row),
    open: (id, mode) => ctx.openObjectKindPanel('card', id, mode),
  }, overrides),
  editorState: (record, { deps }) => cardEditorState(record, { cardRecords: deps.records.card, draftField: deps.draftField }),
} satisfies LayerHooks<'ui', 'card'>
export function cardPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'card' as const
  const draftFront = deps.draftField(objectId, 'front', '') as string
  const summary = deps.objectSummary?.(kind, objectId)
  const front = draftFront || (summary?.kind === kind ? summary.front : '')
  return front.trim() ? cardDisplayTitle({ id: objectId, front }) : kindNewLabel(kind)
}

export function cardChatLabel(id: string, fallback: string, byId: { card: Map<string, { id: string; front: string }> }): string {
  const record = byId.card.get(id)
  return record ? cardDisplayTitle(record) : fallback || id
}
