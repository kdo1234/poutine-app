// The save hooks' types. Type imports only, and no import of kindHooks.ts: an orchestrator imports
// its kind's <kind>.save.ts as a value, so this module must never reach kindContexts.generated.ts,
// which reaches the orchestrators (.dependency-cruiser.cjs no-circular-dependencies counts type imports).
import type { KindDeclaredHooks } from '../../domain/kindTypes.generated'
import type { ObjectKind, ObjectKindRecordMap, TranscriptRecord } from '../../domain/types'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'
import type { ObjectMutationReport, SaveManyRequest, SaveObjectRequest } from '../objectMutationCoordinator'
import type { WorkspacePanelDraftSaveResult } from '../workspacePanelDraft'

export type KindRecord<K extends ObjectKind> = ObjectKindRecordMap[K]
/** What a transcript save takes besides the record: values that stand in for the drafts, and what to do once it is dispatched or refused. */
export type TranscriptSaveOverrides = Partial<Pick<TranscriptRecord, 'transcript' | 'taskSuggestions' | 'speechSegments'>>
export type TranscriptSaveCallbacks = { onPersisted?: () => void; onFailed?: () => void; previous?: TranscriptRecord }
export type DraftFieldRead = (key: string, field: string, fallback: unknown) => unknown
/** `existing`: the loaded record. `record`: the panel's, no drafts on it. `updatedAt`: the save's stamp. */
export type SaveContext<K extends ObjectKind> = { existing: KindRecord<K> | undefined; record: KindRecord<K>; updatedAt: string }
/** Writes somewhere other than the session vault. `'missing'`: that vault is not open here. */
export type KindWriter<K extends ObjectKind> = (saved: KindRecord<K>) => Promise<unknown> | 'missing'
export type KindPanelSaveDeps<K extends ObjectKind> = {
  loadedRecord: (objectId: string) => KindRecord<K> | undefined
  /** The kind's bound `save`, so the panel's save is tracked. */
  save: (record: KindRecord<K>) => unknown
  /** The reader `saveWorkspacePanelDraft` builds: the draft ref first, then the shell's reader. */
  draftField: DraftFieldRead
}
/** The save's other files, and the batch writer that takes them with the record as its first mutation. */
export type KindCompanionBatch = { mutations: SaveManyRequest['mutations']; saveMany: (request: SaveManyRequest) => Promise<ObjectMutationReport> }

/** Every save hook, per-call data first and the kind's context last. */
type SaveHookFns<K extends ObjectKind, C> = {
  isValid: (record: KindRecord<K>, ctx: C) => boolean | Promise<boolean>
  prepareSave: (saved: KindRecord<K>, context: SaveContext<K>, ctx: C) => KindRecord<K> | false | Promise<KindRecord<K> | false>
  writeTarget: (saved: KindRecord<K>, ctx: C) => KindWriter<K> | 'default'
  requestExtras: (saved: KindRecord<K>, existing: KindRecord<K> | undefined, ctx: C) => Partial<SaveObjectRequest>
  afterPersist: (saved: KindRecord<K>, ctx: C) => void
  saveErrorEntry: (path: string, error: unknown, ctx: C) => Parameters<ShowAppError>[0]
  blankRecord: (objectId: string, ctx: C) => KindRecord<K>
  saveRoute: (panelObjectId: string, panel: unknown, deps: KindPanelSaveDeps<K>, ctx: C) => WorkspacePanelDraftSaveResult
  companionWrites: (saved: KindRecord<K>, existing: KindRecord<K> | undefined, ctx: C) => Promise<KindCompanionBatch>
  refuseWrite: (saved: KindRecord<K>, existing: KindRecord<K> | undefined, ctx: C) => Error | undefined
}
export type SaveHookName = keyof SaveHookFns<ObjectKind, unknown>
type DeclaredSave<K extends ObjectKind> = KindDeclaredHooks[K] & SaveHookName
/** A kind's save hooks: the declared ones are required, the others forbidden. */
export type KindSaveHooks<K extends ObjectKind, C> =
  { [N in DeclaredSave<K>]: SaveHookFns<K, C>[N] } & { [N in Exclude<SaveHookName, DeclaredSave<K>>]?: never }
