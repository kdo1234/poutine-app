/**
 * The PanelHelpersContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { ReactNode } from 'react'
import type { ObjectKind, WorkspaceObject } from '../../domain/types'
import type { RelatedPreviewContext, RelatedSectionBaseOptions, WorkspaceOpenMode } from '../types'
import type { TaskOrderContext } from '../useObjectDragAndDrop'
import type { TextSelectionRange } from '../../domain/transcriptText'
import type { ObjectLinkSubject } from '../../components/useObjectLink'
import type { ReadModelListRow, TaskListRow } from '../../services/readModel'
import type { PeopleFieldTarget, ObjectHeaderActionsOptions, PeopleObjectReferenceInputOptions, SchemaInputOptions, TranscriptionApi } from '../../components/panelComposition'

export type RelatedSectionRenderOptions = RelatedSectionBaseOptions & {
  records: ReadonlyArray<WorkspaceObject>
  taskRows?: ReadonlyArray<TaskListRow>
  /** The read-model rows of the section's records: a kind's related row is built from them, not from the record's body (READ-1, PF2). */
  rows?: ReadonlyArray<ReadModelListRow<ObjectKind>>
  reorderContext?: TaskOrderContext
  reorderTaskId?: string
  hiddenPreviewContext?: RelatedPreviewContext
  /** The panel the section belongs to. The add-task row uses it as the new task's scope. */
  parentKind?: ObjectKind
  parentId?: string
}

/**
 * Combined PanelKit API exposed to consumers. Wraps the closure-dependent
 * render helpers, utilities, and transcription bridge (every field closes over
   * AppShellInner-local state: read-model consumers, useObjectFieldRenderers
   * / useObjectEditorChrome deps such as expandedTextareas, dragDrop,
   * objectId/history popovers, openPersonPanel; transcription pulls from useTranscription's editor + draft
 * refs; the person/reference helpers close over knownPeople /
 * vaultSettings.currentUserId).
 */
export interface PanelKitApi {
  renderObjectHeaderActions: (options: ObjectHeaderActionsOptions) => ReactNode
  renderObjectHeaderMeta: (record: { createdAt?: string; updatedAt?: string } | undefined) => ReactNode
  renderPanelExpandAction: (panel: { id: string }) => ReactNode
  renderPanelFindBar: (panelId: string) => ReactNode
  rawButton: (onClick: () => void) => ReactNode
  renderRelatedNewButton: (label: string, disabled: boolean, onClick: () => void) => ReactNode
  renderRelatedSection: (options: import('../types').RelatedItemsSectionOptions) => ReactNode
  /**
   * Generic related-objects renderer used by {@link RelatedObjectSection}. The
   * kind selects which dock-item builder + default heading/filter label apply.
   */
  renderRelatedObjectsSection: (kind: ObjectKind, options: RelatedSectionRenderOptions) => ReactNode

  renderSchemaInput: (options: SchemaInputOptions) => ReactNode
  /** A reference field's open button for `target` (an object link: click mapping, middle-click, object menu). */
  renderReferenceOpenButton: (label: string, target: ObjectLinkSubject, onOpen: (mode: WorkspaceOpenMode) => void) => ReactNode

  objectReferenceLabel: (id: string) => string
  renderPeopleObjectReferenceInput: (options: PeopleObjectReferenceInputOptions) => ReactNode
  /** A dictated name (a choosing moment): the person it names is added by id, else the text stays in the input, unresolved. */
  dictatePersonIntoField: (target: PeopleFieldTarget, text: string, selection?: TextSelectionRange | null, currentInput?: string) => Promise<{ ambiguous: boolean }>
  /** Add the picked person (by id, KIND-3) to the kind's people field. */
  addPeopleToField: (target: PeopleFieldTarget, personId: string) => void
  /** Remove one person (by id) from the kind's people field. */
  removePersonFromField: (target: PeopleFieldTarget, personId: string) => void

  transcription: TranscriptionApi
}
