import type { EditorStates } from '../objectStateHelperDeps'
import type { CreateOptions } from '../kindHooks/kindCreators'
import type { TranscriptSaveCallbacks, TranscriptSaveOverrides } from '../kindHooks/kindSaveHooks'
import type { ObjectKind, TranscriptRecord } from '../../domain/types'
import type { WorkspaceOpenMode, WorkspacePanel, WorkspaceSection } from '../types'
import { createTranscriptIdForTime } from '../../domain/references'
import { localDateKey } from '../uiText'
import { getCreationContextDefaults, type ChatCreationContext } from '../../domain/ruleAdapters'
import { type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest } from '../objectMutationCoordinator'
import { unusedObjectId, type ObjectIdTaken } from '../objectIdReadModel'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import type { ReadModelReader } from '../../services/readModel/client/types'
import { draftFieldSnapshot, type EditorStatesFor } from '../objectStateHelperDeps'
import type { TranscriptPanelHelpers } from '../transcriptPanelHelpers'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'
import { transcriptSaveHooks } from '../kindHooks/transcript.save'
import { kindSaveFields, runKindSave } from './kindSave'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { nowDate } from '../../domain/dateKeys'

export interface TranscriptOrchestratorContext {
  workspaceReady: boolean
  /** The window's mounted vault — panels opened here are scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  /** Loaded transcripts (the app shell's generated record wiring passes them; the save reads the draft). */
  transcriptRecords: TranscriptRecord[]
  /** Every object referencing ids, read fresh (read model object_refs); null when unavailable. */
  /** The primary vault's reader: a save resolves the draft's project and task, and a create checks a
   *  new transcript id, over the whole vault through it (never a render answer that has not arrived). */
  readModel: ReadModelReader
  /** Ids taken by loaded objects (and render answers); a new id is also checked through `readModel`. */
  objectIdTaken: ObjectIdTaken
  objectFieldDrafts: Record<string, Record<string, unknown>>
  /** Live draft reads: a save freezes them (draftFieldSnapshot) while its references resolve. */
  draftField: (key: string, field: string, fallback: unknown) => unknown
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
  chatCreationContext: () => ChatCreationContext
  transcription: {
    setRecordingStartedTranscriptIds: (updater: (current: Set<string>) => Set<string>) => void
  }
  openTranscriptDraft: (record: TranscriptRecord, options?: { focus?: boolean; mode?: WorkspaceOpenMode }) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  /** Whether the vault holds the object's file (a persisted transcript must be loaded before it is saved). */
  isWorkspaceObjectPersisted: (id: string) => boolean
  /** Editor states over a view (objectStateHelpers): a save checks validity over answers fetched through `readModel`. */
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'transcript'> }
  /** The transcript panel helpers over a view (transcriptPanelHelpers.transcriptHelpersFor). */
  transcriptHelpersFor: (...args: Parameters<EditorStatesFor>) => Pick<TranscriptPanelHelpers, 'transcriptRecordForId'>
  // Unused, but kept for signature compatibility with previous extraction notes
  _unused?: {
    setSelectedObjectId?: (kind: ObjectKind, id: string) => void
    openObjectPanel?: (panel: { id: string; vaultId: string; type: 'transcript'; transcriptId: string }, mode?: WorkspaceOpenMode) => void
    setWorkspacePanels?: (updater: (current: WorkspacePanel[]) => WorkspacePanel[]) => void
    setActiveWorkspaceSection?: (section: WorkspaceSection) => void
  }
}

type TranscriptOverrides = TranscriptSaveOverrides
type TranscriptCallbacks = TranscriptSaveCallbacks

export function makeTranscriptOrchestrators(ctx: TranscriptOrchestratorContext) {
  async function transcriptCreateFromButton(options: CreateOptions<'transcript'> = {}) {
    if (!ctx.workspaceReady) return
    const defaults = getCreationContextDefaults('transcript', ctx.chatCreationContext())
    const startTime = nowDate()
    // A stamped id with a random part (W5): unsaved transcript drafts and loaded ids are skipped
    // as it is drawn, and each candidate is checked through the client (an indexed transcript).
    const id = await unusedObjectId(ctx.readModel, 'transcript', () => createTranscriptIdForTime(startTime, (candidate) => (
      ctx.objectFieldDrafts[candidate]?.date !== undefined || ctx.objectIdTaken('transcript', candidate)
    )))
    const date = options.date || localDateKey(startTime)
    const createdAt = startTime.toISOString()
    ctx.transcription.setRecordingStartedTranscriptIds((current) => {
      const next = new Set(current)
      next.delete(id)
      return next
    })
    ctx.openTranscriptDraft({
      id,
      name: options.display ?? '',
      date,
      projectId: options.projectId ?? (defaults.projectId as string | undefined) ?? undefined,
      taskId: options.taskId ?? (defaults.taskId as string | undefined) ?? undefined,
      participants: options.participants ?? (Array.isArray(defaults.participants) ? (defaults.participants as string[]) : []),
      transcript: '',
      taskSuggestions: [],
      createdAt,
      updatedAt: createdAt,
      pinned: false,
      archived: false,
    }, { mode: options.mode })
  }

  /** The save over one draft reader: the live one, or the drafts as a save by id froze them. */
  function saveOver(draftField: TranscriptOrchestratorContext['draftField'], record: TranscriptRecord, overrides?: TranscriptOverrides, callbacks?: TranscriptCallbacks) {
    const spec = assembleKindSaveSpec('transcript', transcriptSaveHooks, { ...ctx, draftField }, { records: ctx.transcriptRecords, draftField })
    // The journal's accumulated segments (useTranscription) go with the drafted text it saved them for.
    const speechSegments = overrides?.speechSegments ?? draftField(record.id, 'speechSegments', record.speechSegments) as TranscriptRecord['speechSegments']
    return runKindSave(spec, record, { workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.transcriptRecords, draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError }, { overrides: { ...overrides, speechSegments }, ...callbacks })
  }

  /** `callbacks` (E2): the iOS speech journal acknowledges a final once its transcript is saved.
   *  Resolves once the save is dispatched (true) or refused (false); the write itself runs on. */
  async function transcriptSave(record: TranscriptRecord, overrides?: TranscriptOverrides, callbacks?: TranscriptCallbacks) {
    return saveOver(ctx.draftField, record, overrides, callbacks)
  }

  async function transcriptSaveById(id: string, overrides?: TranscriptOverrides, callbacks?: Omit<TranscriptCallbacks, 'previous'>) {
    // Every draft is read now, once: a closing panel discards them during the wait below.
    const drafts = draftFieldSnapshot(ctx.draftField)
    for (const field of ['participantInput', 'speechSegments', ...kindSaveFields('transcript').map((item) => item.key)]) drafts(id, field, undefined)
    // Loaded or drafted only: a save by id never makes up a transcript (a late live
    // segment after its vault closed would otherwise create a stray one-chunk file).
    const record = await resolveReadModelView(ctx.readModel, (view) => ctx.transcriptHelpersFor(view, drafts).transcriptRecordForId(id))
    if (!record) {
      callbacks?.onFailed?.()
      return false
    }
    return saveOver(drafts, record, overrides, callbacks)
  }

  return { transcriptCreateFromButton, transcriptSave, transcriptSaveById }
}
