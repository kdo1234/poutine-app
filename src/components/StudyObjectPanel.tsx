import { type ReactNode } from 'react'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { useSchemaObjectPanel } from './useSchemaObjectPanel'
import { EmptyState } from './FormAtoms'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { kindFormDraft, kindFormErrors } from '../app/objectFormModel'
import type { WorkspacePanel } from '../app/types'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { useDeviceClass } from '../app/deviceClassContext'
import { LearnPackAvailability } from '../learn/pack/LearnPackAvailability'
import { useLearnPack } from '../learn/pack/learnPackStore.ts'
import { studyIdForSlug } from '../learn/domain/studyIds.ts'
import { deriveMasteryState } from '../learn/domain/mastery.ts'
import { ConceptView } from '../learn/components/ConceptView'
import { QuickCheckSheet } from '../learn/components/QuickCheckSheet'
import { ConceptWarmUp } from '../learn/components/ConceptWarmUp'
import { useLearnCardRowsBySlug } from '../learn/hooks/useLearnCardRows'
import { useQuickCheckFlow } from '../learn/hooks/useQuickCheckFlow'
import { useLearnActions } from '../learn/hooks/useLearnActions'
import { getKernelClient } from '../learn/kernel/kernelClient'
import { learnKernelBaseUrl } from '../learn/kernel/kernelBaseUrl'
import { openObjectAction } from '../app/actions/objectActions'

/**
 * `study` kind panel (docs/learn-module-design.md §5): replaces the
 * generated generic schema panel so opening a study object anywhere
 * (search, a card's source link) shows the concept page via the same
 * `ConceptView` the Learn utility panel uses, under the study's schema form
 * like every other kind (D4a: only the fields kinds/study.kind.toml marks
 * panelHidden stay out of it).
 */
export function StudyObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: 'study' }> }): ReactNode {
  const { editorStates: { study: studyEditorState }, draftField } = useVaultDrafts()
  const { navActions } = useNavigation()
  const { studySaveNotebook } = useRecordActions()
  const { markKnown, completeProject } = useLearnActions()
  const deviceClass = useDeviceClass()
  const { pack, error: packError, retry: retryLearnPack } = useLearnPack()
  const quickCheck = useQuickCheckFlow()
  // Same session-wide kernel singleton the Learn utility panel uses (design
  // §4: "one worker per app session") — opening a study object directly
  // (search, a card's source link) gets the same live Run/See tabs.
  const kernel = getKernelClient(learnKernelBaseUrl)

  const scaffold = useSchemaObjectPanel({
    kind: 'study',
    panel,
    objectId: panel.studyId,
    blankRecord: () => createBlankObjectRecord('study', { id: panel.studyId }),
    indexedFallback: 'always',
  })
  const { record, readModel, mutationReady } = scaffold

  // The concept comes from the pack by the panel's id, so a concept with no record yet shows:
  // browsing writes nothing, the first real activity creates the record.
  const concept = pack?.concepts.find((item) => studyIdForSlug(item.id) === panel.studyId)
  const title = concept?.title ?? record.slug ?? 'Study'
  const cardsBySlug = useLearnCardRowsBySlug(readModel, pack)
  const cards = concept ? cardsBySlug.get(concept.id) ?? [] : []
  const status = deriveMasteryState(
    record.slug ? { state: record.state === 'done' ? 'done' : 'in-progress' } : undefined,
    cards.map((card) => ({ intervalDays: card.intervalDays })),
  )

  const draft = kindFormDraft('study', record, draftField)
  return (
    <ObjectPanelRenderer
      key={panel.id}
      definition={objectPanelDefinition('study')}
      record={record}
      title={title}
      draft={draft}
      errors={kindFormErrors('study', record, draft, scaffold.fieldError)}
      disabled={!mutationReady}
      onChange={scaffold.patchFieldDraft}
      relatedSections={
        !pack ? (
          <LearnPackAvailability error={packError} onRetry={retryLearnPack} />
        ) : !concept ? (
          <div className="screen-content"><EmptyState>This concept is no longer in the Learn pack.</EmptyState></div>
        ) : (
          <>
            <ConceptView
              pack={pack}
              concept={concept}
              status={status}
              cards={cards}
              warmUp={status === 'done' || status === 'mastered'
                ? null
                : <ConceptWarmUp key={concept.id} pack={pack} concept={concept} cardsBySlug={cardsBySlug} />}
              deviceClass={deviceClass}
              onNavigateConcept={(id) => openObjectAction(navActions, { kind: 'study', id: studyIdForSlug(id) })}
              onStartQuiz={() => quickCheck.start(concept)}
              onMarkKnown={() => void markKnown(concept)}
              onOpenCard={(cardId, mode) => openObjectAction(navActions, { kind: 'card', id: cardId }, mode)}
              kernel={kernel}
              notebook={record.notebook}
              onSaveNotebook={(markdown) => studySaveNotebook(concept.id, markdown)}
              isDone={record.state === 'done'}
              // A project concept's exercises all passed: create its cards, then mark it done.
              onCompleted={() => void completeProject(concept)}
              onConceptCompleted={() => {}}
            />
            {quickCheck.pending ? (
              <QuickCheckSheet
                concept={quickCheck.pending.concept}
                pack={pack}
                saving={quickCheck.saving}
                onFinish={(answers) => void quickCheck.complete(answers)}
                onCancel={quickCheck.cancel}
              />
            ) : null}
          </>
        )
      }
      {...scaffold.panelChrome}
      saveError={scaffold.saveError(scaffold.lazyLoadError ?? '')}
      actions={scaffold.headerActions({ title, editorState: studyEditorState(record) })}
    />
  )
}
