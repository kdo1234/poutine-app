import type { EditorStates } from '../objectStateHelperDeps'
import type { CreateOptions } from '../kindHooks/kindCreators'
import { dispatchKindSave, type KindSaveContext, type OrchestratorDraftMutations } from './kindSave'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { paperSaveHooks } from '../kindHooks/paper.save'
import type { ObjectKind, PaperRecord, WorkspaceObject } from '../../domain/types'
import type { WorkspaceOpenMode } from '../types'
import { createPageIdForTime } from '../../domain/references'
import type { ReadModelReader } from '../../services/readModel/client/types'
import type { EditorStatesFor } from '../objectStateHelperDeps'
import { unusedObjectId, type ObjectIdTaken } from '../objectIdReadModel'
import { localDateKey } from '../uiText'
import { getCreationContextDefaults, type ChatCreationContext } from '../../domain/ruleAdapters'
import { openDraftRecord } from '../openedDrafts'
import { recordWithDefaults } from '../../domain/newRecord'
import { nowDate } from '../../domain/dateKeys'

export interface PaperOrchestratorContext extends OrchestratorDraftMutations {
  workspaceReady: boolean
  /** Loaded papers: only the saved paper's own previous version is looked up here. */
  paperRecords: PaperRecord[]
  /** The primary vault's reader: a save resolves the project draft's id, and a create checks a new
   *  paper id, over the whole vault through it (never a render answer that has not arrived). */
  readModel: ReadModelReader
  /** The vault this save writes, so a delete during the await is not written back (APP-4). */
  sessionVaultId?: string
  /** Ids taken by loaded objects (and render answers); a new id is also checked through `readModel`. */
  objectIdTaken: ObjectIdTaken
  /** Fresh read of the rows' linked tasks and notes, one load of the full files (READ-3). */
  loadObjects: (requests: readonly { kind: ObjectKind; id: string }[]) => Promise<Array<WorkspaceObject | null>>
  chatCreationContext: () => ChatCreationContext
  /** Editor states over a view (objectStateHelpers): a save checks validity over answers fetched through `readModel`. */
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'paper'> }
  openPaperPanel: (id: string, mode?: WorkspaceOpenMode) => void
}


export function makePaperOrchestrators(ctx: PaperOrchestratorContext) {
  async function paperCreateFromButton(options: CreateOptions<'paper'> = {}) {
    if (!ctx.workspaceReady) return
    const mode = options.mode
    const typedName = options.display?.trim() ?? ''
    const now = nowDate().toISOString()
    const defaults = getCreationContextDefaults('paper', ctx.chatCreationContext())
    const startTime = nowDate()
    // A stamped id with a random part (W5): loaded ids are skipped as it is drawn, and each
    // candidate is checked through the client (an indexed paper).
    const id = await unusedObjectId(ctx.readModel, 'paper', () => createPageIdForTime(startTime, (candidate) => ctx.objectIdTaken('paper', candidate)))
    const page: PaperRecord = recordWithDefaults('paper', {
      id,
      date: localDateKey(startTime),
      name: '',
      projectId: (defaults.projectId as string | undefined) ?? undefined,
      taskId: (defaults.taskId as string | undefined) ?? undefined,
      participants: Array.isArray(defaults.participants) ? (defaults.participants as string[]) : [],
      rows: [],
      createdAt: now,
      updatedAt: now,
      pinned: false,
      archived: false,
    })
    openDraftRecord(page, typedName ? { name: typedName } : {}, ctx.patchDrafts, () => ctx.openPaperPanel(page.id, mode))
  }

  const saveContext = (): KindSaveContext<'paper'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.paperRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
  const saveSpec = assembleKindSaveSpec('paper', paperSaveHooks, ctx, { records: ctx.paperRecords, draftField: ctx.draftField })

  /** Saves the paper draft; resolves true once it is persisted, false when it
   * was not saved (not ready, invalid, or the write failed). Never rejects. */
  async function paperSave(record: PaperRecord): Promise<boolean> {
    const dispatch = await dispatchKindSave(saveSpec, record, saveContext())
    return dispatch.dispatched && dispatch.written
  }

  return { paperCreateFromButton, paperSave }
}
