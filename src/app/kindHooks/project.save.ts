import { inboxProjectName, isInboxProjectId } from '../../domain/inboxProject'
import { recordWithDefaults } from '../../domain/newRecord'
import type { ProjectRecord } from '../../domain/types'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import type { WorkspacePanel } from '../types'
import { dispatchedSaveResult } from '../workspacePanelDraft'
import type { KindSaveHooks } from './kindSaveHooks'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import type { ReadModelReader } from '../../services/readModel/client/types'
import type { PendingTargetStore } from '../pendingReferenceTargets'
import { projectNameAvailabilityFromReadModel } from '../projectNameReadModel'
import { projectNameUncheckedMessage } from '../../domain/projectNameAvailability'
import { nowDate } from '../../domain/dateKeys'

export function blankProjectRecord(id: string, now: string): ProjectRecord {
  return recordWithDefaults('project', { id, name: '', description: '', favorite: false, members: [], createdAt: now, updatedAt: now, pinned: false, archived: false })
}

export type ProjectSaveHookContext = {
  readModel: ReadModelReader
  /** The vault this save writes, so a delete during the await is not written back (APP-4). */
  sessionVaultId?: string
  setObjectSaveErrors: (updater: (current: Record<string, string>) => Record<string, string>) => void
  clearObjectEditorState: (oldKey: string, newKey: string) => void
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
  patchDraft: (key: string, field: string, value: unknown) => void
  panelProjectName?: (panel: Extract<WorkspacePanel, { type: 'project' }>) => string
  projectReferenceLabel?: (id: string) => string
}

export const projectSaveHooks = {
  // The name check in prepareSave is the save's validity: it needs the read model's answer and shows its own message.
  isValid: () => true,
  prepareSave: async (saved, { existing, record }, ctx) => {
    const key = record.id
    const refuse = (message: string) => {
      ctx.setObjectSaveErrors((current) => ({ ...current, [key]: message }))
      return false as const
    }
    if (isInboxProjectId(existing?.id) && saved.name !== inboxProjectName) return refuse(`${inboxProjectName} is a system project and cannot be renamed.`)
    if (!saved.name) return refuse('Enter a project name.')
    const nameStatus = await resolveReadModelView(ctx.readModel, (view) => projectNameAvailabilityFromReadModel(view)(saved.name, { selfId: existing?.id, selfName: existing?.name ?? '' }))
    // A deleted project shows no name error: the guard's refusal is silent, so it is asked first too.
    if (draftSaveLostToLocalDelete(record.id, ctx.sessionVaultId)) return false
    if (nameStatus === 'unknown') return refuse(projectNameUncheckedMessage)
    if (nameStatus === 'taken') return refuse(`Another project is already named ${saved.name}.`)
    ctx.clearObjectEditorState(key, key)
    return saved
  },
  afterPersist: (saved, ctx) => {
    const target = ctx.pendingSingleReferenceTargets.take([`project:${saved.id}`])
    if (target && target.refKind === 'project') ctx.patchDraft(target.recordId, target.draftFieldName, saved.id)
  },
  // A project the panel shows but this window has not loaded saves under the label it shows (create-only refuses it if the file exists).
  saveRoute: (projectId, panel, deps, ctx) => {
    const loaded = deps.loadedRecord(projectId)
    if (loaded) return dispatchedSaveResult(deps.save(loaded))
    const label = ctx.panelProjectName?.(panel as Extract<WorkspacePanel, { type: 'project' }>) || ctx.projectReferenceLabel?.(projectId) || projectId
    const record = { ...blankProjectRecord(projectId, nowDate().toISOString()), name: label === projectId ? '' : label }
    return dispatchedSaveResult(deps.save(record))
  },
} satisfies KindSaveHooks<'project', ProjectSaveHookContext>
