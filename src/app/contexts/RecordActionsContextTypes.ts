/**
 * The RecordActionsContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { CardRecord, NoteRecord, ObjectKind, StudyRecord, LearndayRecord, LearnpackRecord, TaskRecord, TranscriptRecord, TranscriptTaskSuggestion, WorkspaceObject } from '../../domain/types'
import type { CreateAnyKind } from '../kindHooks/kindCreators'
import type { KindsWith } from '../kindHooks/kindHooks'
import type { KindRecord } from '../kindHooks/kindSaveHooks'
import type { IdArgKind, RecordArgKind } from '../objectStateHelperDeps'
import type { ContrastEntry, GlossaryEntry, PackConcept } from '../../learn/domain/packTypes'
import type { LearnCardDraft } from '../../learn/domain/learnCards'
import type { TaskEditorDraft } from '../types'
import type { LearndayCounts } from '../../learn/activity/learndayIds'
import type { ObjectMutationReport, SaveObjectRequest } from '../objectMutationCoordinator'
import type { ReviewGrade } from '../../domain/spacedRepetition'
import type { PersonMergePeople } from '../orchestrators/personOrchestrators'
import type { CaptureSourceLinks } from '../../domain/captureSource'
import type { ChecklistTaskCreateRequest, PromotedChecklistTask } from '../promotedChecklistTask'

/**
 * Combined RecordActions API exposed to consumers. Wraps the closure-dependent
 * create/delete/save/clone orchestrators (these close over AppShellInner-local
 * state: vault draft setters, persistence helpers, confirm/toast dispatchers,
 * panel-open callbacks, the registry-backed CRUD dispatchers, and
 * transcript-suggestion mutators).
 */
/** A kind only known at run time (the autosave, the generic panel): the arg is a record of the kind, or its id. */
type SaveOfRunTimeKind = <K extends ObjectKind>(kind: K, arg: KindRecord<K> | string) => unknown

export interface RecordActionsApi {
  /**
   * Generic CRUD dispatcher — single entry point per verb that consults
   * Object-kind UI config known kinds and routes to the per-kind orchestrators.
   */
  crud: {
    create: CreateAnyKind
    save: {
      <K extends RecordArgKind>(kind: K, record: KindRecord<K>): unknown
      (kind: IdArgKind, id: string): unknown
    } & SaveOfRunTimeKind
    delete: <K extends ObjectKind>(kind: K, arg: KindRecord<K> | string, options?: { confirm?: boolean }) => unknown
    clone: <K extends KindsWith<'cloneDraft'>>(kind: K, record: KindRecord<K>) => unknown
  }

  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  /** A file dropped or pasted on an object becomes a source linked to it (task, project, people, chat). */
  sourceCreateFromFile: (file: File, links: CaptureSourceLinks) => Promise<{ id: string; title: string } | null>
  /** A file or link dropped on Sources. Files become sources; an http(s) link becomes a web source. */
  sourceCaptureFromFiles: (files: readonly File[], options?: { url?: string }) => Promise<void>
  /** Create a flashcard from a capture path (selection action / extraction review). */
  cardCreateFromCapture: (payload: { front: string; back?: string; sourceId?: string; tags?: string[]; sourceAnchor?: string }, options?: { open?: boolean }) => Promise<CardRecord | null>
  /**
   * Apply one graded flashcard review to the card with this id, as its file holds it (its scheduler + shared
   * mutation path). `wrongAnswer` is what a Check found, in the same write: an answer, `null` for a right one,
   * left out when no Check ran.
   */
  cardApplyReview: (cardId: string, grade: ReviewGrade, todayKey?: string, wrongAnswer?: string | null) => Promise<CardRecord | null>
  /** Learn module: "I already know this" — marks the concept done + known without a quick check. */
  studyMarkKnown: (slug: string) => Promise<StudyRecord | null>
  /** Learn module: quick-check "Next concept" / project completion — marks the concept done (no "known" claim). */
  studyMarkDone: (slug: string) => Promise<StudyRecord | null>
  /** Learn module: creates every `[[cards]]` entry (and, given the glossary, the owned terms' `term` cards) for a concept that doesn't already exist (idempotent by `learnRef`); returns the concept's full card set. */
  learnEnsureCardsForConcept: (concept: PackConcept, options?: { glossary?: readonly GlossaryEntry[]; contrasts?: readonly ContrastEntry[] }) => Promise<CardRecord[]>
  /** Learn module (PLAN.md §16.1 item 3): create or update a page's `explain` card with your latest explanation. */
  learnSaveExplanation: (input: { slug: string; title: string; keyPoints: readonly string[]; explanation: string }) => Promise<CardRecord | null>
  /** Learn module (PLAN.md §17 item 2): writes the "Learn: confusing passages" note with a new body. */
  learnSaveConfusionNote: (existing: NoteRecord | null, body: string) => Promise<NoteRecord | null>
  /** Learn module (PLAN.md §17 item 5): one generated card (e.g. a rebuild's), created once by `learnRef`. */
  learnEnsureCard: (draft: LearnCardDraft) => Promise<CardRecord | null>
  /** Learn packs: mark a pack installed in this vault (synced), or record its newer version. */
  learnpackInstall: (packId: string, version: string) => Promise<LearnpackRecord | null>
  personMergePeople: PersonMergePeople
  /** Learn activity: adds to this device's counts for one local day, over the file as it is (heatmap, daily streak). */
  learndayAddCounts: (date: string, device: string, delta: LearndayCounts) => Promise<LearndayRecord | null>
  /** Learn module (S12a): debounced Run-tab notebook persistence (creates the study record if missing). */
  studySaveNotebook: (slug: string, notebook: string) => Promise<StudyRecord | null>
  /** Learn listening mode: adds a concept to Up next (or, with `upNext: null`, removes it); `existing` is the study hydrated from disk (null when missing). */
  studySetUpNext: (input: { slug: string; existing: StudyRecord | null; upNext: { readLater: boolean } | null }) => Promise<StudyRecord | null>
  /** Learn listening mode: records where listening got to in a concept (synced resume); `existing` is the study hydrated from disk (null when missing). */
  studySetListened: (input: { slug: string; existing: StudyRecord | null; listened: { at: string; unitId: string | null; sentenceIndex: number } }) => Promise<StudyRecord | null>
  publishLoadedWorkspaceObject: (kind: ObjectKind, object: WorkspaceObject) => void
  invalidateWorkspaceObject: (kind: ObjectKind, objectId: string) => void
  /** The promote rollback: objects created a moment ago, removed together with no check and no undo. */
  removeJustCreated: (kind: ObjectKind, ids: readonly string[]) => Promise<{ ok: boolean; error?: string }>

  updateTaskDraft: (task: TaskRecord, patch: Partial<TaskEditorDraft>) => void
  snoozeTaskToTomorrow: (id: string) => void
  snoozeTasksToTomorrow: (ids: string[]) => void

  toggleObjectPinned: (kind: ObjectKind, id: string) => void
  toggleObjectArchived: (kind: ObjectKind, id: string) => void


  updateTranscriptTaskSuggestion: (record: TranscriptRecord, index: number, suggestion: TranscriptTaskSuggestion) => void
  /** Promote one checklist line: parse the title, save the task, return its link text. */
  taskCreateFromChecklist: (request: ChecklistTaskCreateRequest) => Promise<PromotedChecklistTask>
  createTaskAndRemoveSuggestion: (record: TranscriptRecord, index: number, suggestion: TranscriptTaskSuggestion) => void | Promise<unknown>
  removeTranscriptTaskSuggestion: (record: TranscriptRecord, index: number, options?: { persist?: boolean }) => void
}
