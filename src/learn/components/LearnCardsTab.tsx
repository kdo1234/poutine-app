import { useState, type ReactNode } from 'react'
import { CheckboxInput, EmptyState } from '../../components/FormAtoms'
import { TextButton } from '../../components/TextButton'
import { ObjectLinkButton } from '../../components/ObjectLinkButton'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { queryReadModelListRows } from '../../app/readModelListRows'
import { useReadModelView } from '../../app/readModel/hooks'
import { normalizedTags } from '../../domain/taskNoteTags'
import { AnkiCsvExchange } from './AnkiCsvExchange'
import { openObjectAction } from '../../app/actions/objectActions'

/** Cards inside Learn: create one here, open it, and exchange Anki CSV. The card kind stays searchable; it is not a sidebar row. */
export function LearnCardsTab({ workspaceReady }: { workspaceReady: boolean }): ReactNode {
  const readModel = useReadModelView()
  const { navActions } = useNavigation()
  const { crud, cardCreateFromCapture } = useRecordActions()
  const [showArchived, setShowArchived] = useState(false)
  const cards = queryReadModelListRows(readModel, { kind: 'card', filters: { archive: showArchived ? 'withArchived' : 'active' }, limit: 200 }).rows
  return (
    <div className="learn-cards-tab">
      <TextButton disabled={!workspaceReady} onClick={() => { void crud.create('card') }}>New card</TextButton>
      <CheckboxInput label="Show archived" checked={showArchived} onChange={setShowArchived}>Show archived</CheckboxInput>
      {cards.length === 0 ? <EmptyState>No cards yet.</EmptyState> : (
        <ul>
          {cards.map((row) => (
            <li key={row.id}>
              <ObjectLinkButton target={{ kind: 'card', id: row.id, title: row.front || 'Untitled card' }} onOpen={(mode) => openObjectAction(navActions, { kind: 'card', id: row.id }, mode)}>{row.front || 'Untitled card'}</ObjectLinkButton>
              {row.archived ? <small className="dock-row-context">Archived</small> : null}
            </li>
          ))}
        </ul>
      )}
      <AnkiCsvExchange
        cards={cards.map((row) => ({ front: row.front, back: row.back, tags: (row.tags ?? []).join(' ') }))}
        onImport={(imported) => {
          for (const card of imported) void cardCreateFromCapture({ front: card.front, back: card.back, tags: normalizedTags(card.tags.split(/[\s,]+/u)) })
        }}
      />
    </div>
  )
}
