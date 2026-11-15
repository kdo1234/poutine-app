import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { useSchemaObjectPanel } from './useSchemaObjectPanel'
import { LinkedObjectReferenceDisplay, MetadataGrid, PanelSection } from './ObjectPanelShared'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { createBlankCardRecord } from '../domain/cards'
import { isLeechCard } from '../domain/cardScheduling'
import { cardPanelModel, cardScheduleMetadataRows, cardSourcePresentation, cardSourceTitleLookup } from '../app/cardPanelModel'
import { pendingCard, takeCardBackFocus } from '../app/pendingCardDrafts'
import { useReadModelView } from '../app/readModel/hooks'
import type { WorkspacePanel } from '../app/types'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { openObjectAction } from '../app/actions/objectActions'

export function CardObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'card' }> }): ReactNode {
  const { draftField, editorStates: { card: cardEditorState } } = useVaultDrafts()
  const { byId: { card: cardById } } = useVaultRecords()
  const { navActions } = useNavigation()
  const readModel = useReadModelView()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const scaffold = useSchemaObjectPanel({
    kind: 'card',
    panel,
    objectId: panel.cardId,
    blankRecord: () => cardById.get(panel.cardId) ?? pendingCard(panel.cardId) ?? createBlankCardRecord({ id: panel.cardId }),
  })
  const { record, mutationReady, fieldError } = scaffold
  const model = cardPanelModel(record, { draftField })
  const draft = kindFormDraft('card', record, draftField)
  const title = model.title
  const sourceLookup = useMemo(() => cardSourceTitleLookup(readModel, record.sourceId), [readModel, record.sourceId])
  const source = cardSourcePresentation(record.sourceId, sourceLookup.title, sourceLookup.loading)
  const sourceKind = sourceLookup.kind
  useEffect(() => {
    if (!takeCardBackFocus(panel.cardId)) return
    rootRef.current?.querySelector<HTMLElement>('[aria-label="Card back"]')?.focus()
  }, [panel.cardId])
  return (
    <div ref={rootRef}>
    <ObjectPanelRenderer
      key={panel.id}
      definition={objectPanelDefinition('card')}
      record={record}
      title={title}
      draft={draft}
      errors={kindFormErrors('card', record, draft, fieldError)}
      disabled={!mutationReady}
      onChange={scaffold.patchFieldDraft}
      relatedSections={
        <div className="card-detail">
          {isLeechCard(record) ? (
            <p className="card-leech-banner" role="note">{`Leech: missed ${record.lapses ?? 0} times. Consider rewriting this card.`}</p>
          ) : null}
          {record.sourceId && sourceKind ? (
            <PanelSection className="object-tab-panel">
              <LinkedObjectReferenceDisplay
                label="Source"
                kind={sourceKind}
                id={record.sourceId}
                title={source?.title ?? 'Missing'}
                exists={source ? !source.missing : false}
                onOpen={(_reference, mode) => openObjectAction(navActions, { kind: sourceKind, id: record.sourceId ?? '' }, mode)}
              />
            </PanelSection>
          ) : null}
          <PanelSection className="object-tab-panel metadata-grid" title="Review schedule">
            <MetadataGrid rows={cardScheduleMetadataRows(record)} className={null} />
          </PanelSection>
        </div>
      }
      {...scaffold.panelChrome}
      saveError={scaffold.saveError(scaffold.lazyLoadError ?? '')}
      actions={scaffold.headerActions({ title, editorState: cardEditorState(record) })}
    />
    </div>
  )
}
