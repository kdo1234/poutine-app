import { createShortId } from '../../domain/ids'
import { type DeleteOutcome, type RemoveObjects } from '../objectRemove'
import type { CreateOptions } from '../kindHooks/kindCreators'
import { deleteUnknownMessage, singleDeleteLabel } from '../../domain/deleteWording'
import type { MutableRefObject } from 'react'
import type { PendingTargetStore } from '../pendingReferenceTargets'
import type { ProjectRecord, ObjectKind, WorkspaceObject, SelectedObjectIds } from '../../domain/types'
import type { WorkspaceOpenMode, WorkspacePanel } from '../types'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { isReadModelUnavailableError, type ReadModelReader } from '../../services/readModel/client/types'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { getCreationContextDefaults, type ChatCreationContext } from '../../domain/ruleAdapters'
import { canReparentProject } from '../../domain/inboxProject'
import { unknownScalarText } from '../../domain/unknownText'
import { saveManySaveMutation, mutationFailure, type ObjectMutationReport, type SaveManyRequest, type SaveObjectRequest } from '../objectMutationCoordinator'
import type { DraftFieldRead } from '../../domain/kindDraftFields'
import { blankProjectRecord, projectSaveHooks } from '../kindHooks/project.save'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { runKindSave, saveKindPanel, type KindSaveContext } from './kindSave'
import { readListRows } from '../../services/readModel/client/typedReads'
import type { RenameObjectWorkspaceContext } from './renameContext'
import { vaultWriteFailureEntry, type ShowAppError } from '../../services/vaultFileErrorMessage'
import { trackedSave } from '../pendingSaves'
import { logRuntimeError } from '../../services/logger'
import { nowDate } from '../../domain/dateKeys'

export interface ProjectOrchestratorContext {
  workspaceReady: boolean
  /** The window's mounted vault — panels opened here are scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  /** Loaded projects: only the project a panel or command names is looked up here. */
  projectRecords: ProjectRecord[]
  /** The primary vault's reader: a create resolves the parent's label over the whole vault through it. */
  readModel: ReadModelReader
  selectedObjectIds: SelectedObjectIds
  objectFieldDraftsRef: MutableRefObject<Record<string, Record<string, unknown>>>
  setObjectFieldDrafts: (updater: (current: Record<string, Record<string, unknown>>) => Record<string, Record<string, unknown>>) => void
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  patchDraft: (key: string, field: string, value: unknown) => void
  draftField: (key: string, field: string, fallback: unknown) => unknown
  setObjectSaveErrors: (updater: (current: Record<string, string>) => Record<string, string>) => void
  clearObjectEditorState: (oldKey: string, newKey: string) => void
  clearSelectedObjectId: (kind: ObjectKind) => void
  openObjectPanel: (panel: { id: string; vaultId: string; type: 'project'; projectId: string }, mode?: WorkspaceOpenMode) => void
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  isWorkspaceObjectPersisted: (id: string) => boolean
  showAppError: ShowAppError
  /** The one delete (`removeObjects`): check, confirm, one batch. */
  removeObjects: RemoveObjects
  /** The whole project file (STORE-4). Null when it cannot be read. */
  loadObject: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  /** 0 when the user picks "Move children up"; anything else leaves the project and its children. */
  offerMoveProjectChildren: (name: string) => Promise<number | false | null>
  showDeleteBlocked: (reason: string) => void
  /** The project panel's save: the project spec (src/app/kindHooks/project.save.ts). */
  saveProjectRecord: (record: ProjectRecord) => boolean | Promise<boolean>
  chatCreationContext: () => ChatCreationContext
  /** The person whose chat context is open: a new project's owner. */
  chatContextPersonId: string
}

/** The loaded project with `projectId`, looked up by id only. */
function loadedProject(ctx: { projectRecords: readonly ProjectRecord[] }, projectId: string) {
  return ctx.projectRecords.find((project) => project.id === projectId)
}

export function makeProjectOrchestrators(ctx: ProjectOrchestratorContext) {
  /** A "New project" panel under its own id, which keys its draft (a second one never resets the first, APP-2). */
  function projectOpenNamedDraft(mode?: WorkspaceOpenMode): string {
    const projectId = createShortId('project')
    const key = projectId
    ctx.setObjectSaveErrors((current) => ({ ...current, [key]: '' }))
    ctx.patchDrafts(key, {
      name: '',
      description: '',
      // Reference drafts hold ids (KIND-3): the owner field shows the person's current label.
      owner: ctx.chatContextPersonId,
      participant: [],
      participantInput: '',
    })
    ctx.clearSelectedObjectId('project')
    ctx.openObjectPanel({ id: `project:${projectId}`, vaultId: ctx.sessionVaultId, type: 'project', projectId }, mode)
    return projectId
  }

  function projectCreateFromButton(options: CreateOptions<'project'> = {}) {
    if (!ctx.workspaceReady) return ''
    const defaults = getCreationContextDefaults('project', ctx.chatCreationContext())
    // The id is the project's id for life and keys this panel's draft;
    // two "New project" panels never share one (APP-2).
    const projectId = createShortId('project')
    const key = projectId
    const parentProjectId = options.parentProjectId ?? ''
    // Reference drafts hold ids (KIND-3); the fields show each id's current label.
    ctx.patchDrafts(key, {
      name: options.display ?? '',
      description: '',
      favorite: false,
      ownerId: parentProjectId ? '' : unknownScalarText(defaults.ownerId ?? ''),
      parentProjectId,
      members: [],
      participantInput: '',
    })
    ctx.setObjectSaveErrors((current) => ({ ...current, [key]: '' }))
    ctx.clearSelectedObjectId('project')
    ctx.openObjectPanel({ id: `project:${projectId}`, vaultId: ctx.sessionVaultId, type: 'project', projectId }, options.mode)
    return projectId
  }

  /** Deletes the project `projectId` (the panel's or the list row's id, never a name: two
   *  projects can share one). `record` is the project read fresh when it is not loaded. */
  async function projectRemove(projectId: string, options: { confirm?: boolean; record?: ProjectRecord } = {}): Promise<DeleteOutcome> {
    if (!ctx.workspaceReady || !projectId) return 'cancelled'
    const record = options.record?.id === projectId ? options.record : ctx.projectRecords.find((item) => item.id === projectId)
    if (!record || !ctx.isWorkspaceObjectPersisted(record.id)) return 'cancelled'
    const children = await directChildProjects(ctx, projectId)
    if (children === 'unknown') {
      ctx.showDeleteBlocked(deleteUnknownMessage)
      return 'unknown'
    }
    const stuck = children.find((child) => !canReparentProject(child))
    if (stuck) {
      ctx.showDeleteBlocked(`Cannot delete: ${stuck.name || 'a child project'} cannot be moved.`)
      return 'blocked'
    }
    if (children.length > 0) {
      // Moving children is not a delete, and a decline is not a blocked-delete notice.
      if (await ctx.offerMoveProjectChildren(record.name) !== 0) return 'cancelled'
      await moveProjectChildrenUp(ctx, record, children)
      return 'cancelled'
    }
    const nextParentId = record.parentProjectId ?? ''
    const outcome = await ctx.removeObjects([{ kind: 'project', id: projectId, title: record.name }], singleDeleteLabel('project', record.name), { confirm: options.confirm })
    if (outcome === 'deleted') {
      ctx.setObjectFieldDrafts((current) => draftsWithoutProject(current, projectId, nextParentId))
      ctx.objectFieldDraftsRef.current = draftsWithoutProject(ctx.objectFieldDraftsRef.current, projectId, nextParentId)
    }
    return outcome
  }

  /** Saves the project panel for `projectId` (saved, or a new panel's provisional id). */
  async function projectSave(projectId: string) {
    const record = loadedProject(ctx, projectId) ?? blankProjectRecord(projectId, nowDate().toISOString())
    return Boolean(await ctx.saveProjectRecord(record))
  }

  return { projectCreateFromButton, projectOpenNamedDraft, projectRemove, projectSave }
}

/** Direct children of `projectId`, or `'unknown'` when the index or a child file cannot answer (READ-2). */
async function directChildProjects(ctx: ProjectOrchestratorContext, projectId: string): Promise<ProjectRecord[] | 'unknown'> {
  let page
  try {
    page = await readListRows(ctx.readModel, {
      kind: 'project',
      filters: { parentProjectId: projectId, archive: 'withArchived' },
      page: { limit: 10_000, offset: 0 },
    })
  } catch (error) {
    if (isReadModelUnavailableError(error)) return 'unknown'
    throw error
  }
  if (page.error || page.loading || page.rows.length < page.totalCount) return 'unknown'
  const children: ProjectRecord[] = []
  for (const row of page.rows) {
    if (row.id === projectId) continue
    let loaded: WorkspaceObject | null
    try {
      loaded = await ctx.loadObject('project', row.id)
    } catch (error) {
      logRuntimeError('vault.project_child_read_failed', error)
      return 'unknown'
    }
    if (!loaded || loaded.id !== row.id) return 'unknown'
    children.push(loaded as ProjectRecord)
  }
  return children
}

/** Reparent direct children onto `record`'s parent. Not a delete: the project, its panel and its
 *  own draft stay. Child drafts that name it as parent move with them (KIND-3). */
async function moveProjectChildrenUp(ctx: ProjectOrchestratorContext, record: ProjectRecord, children: readonly ProjectRecord[]) {
  const path = vaultPathForObject('project', record.id)
  const nextParentId = record.parentProjectId ?? ''
  const now = nowDate().toISOString()
  const report = await ctx.saveManyObjectMutations({
    source: 'orchestrator',
    allOrNothing: true,
    mutations: children.map((child) => saveManySaveMutation('project', { ...child, parentProjectId: nextParentId, updatedAt: now }, child)),
  })
  const failed = mutationFailure(report)
  if (failed) {
    ctx.showAppError(vaultWriteFailureEntry(failed.path ?? path, failed))
    return
  }
  ctx.setObjectFieldDrafts((current) => moveChildDraftParents(current, record.id, nextParentId))
  ctx.objectFieldDraftsRef.current = moveChildDraftParents(ctx.objectFieldDraftsRef.current, record.id, nextParentId)
}

/** Child drafts whose parent is `projectId` move to `nextParentId`. The project's own draft stays. */
function moveChildDraftParents(current: Record<string, Record<string, unknown>>, projectId: string, nextParentId: string) {
  const ownKey = projectId
  const next = { ...current }
  for (const [key, fields] of Object.entries(next)) {
    if (key === ownKey) continue
    if (fields.parentProjectId === projectId) next[key] = { ...fields, parentProjectId: nextParentId }
  }
  return next
}

/** The drafts after deleting `projectId`: its own draft goes, and a parent field that holds its
 *  id becomes `nextParentId` (reference drafts hold ids, KIND-3). */
function draftsWithoutProject(current: Record<string, Record<string, unknown>>, projectId: string, nextParentId: string) {
  const next = { ...current }
  delete next[projectId]
  for (const [key, fields] of Object.entries(next)) {
    if (fields.parentProjectId === projectId) next[key] = { ...fields, parentProjectId: nextParentId }
  }
  return next
}

export interface RenameProjectContext extends RenameObjectWorkspaceContext {
  /** The vault this save writes, so a delete during the await is not written back (APP-4). */
  sessionVaultId?: string
  /** Loaded projects: only the renamed project is looked up here. */
  projectRecords: ProjectRecord[]
  /** The primary vault's reader: the whole-vault duplicate-name check (src/app/projectNameReadModel.ts)
   *  and the draft's reference ids are answered through it at save time (READ-2: unknown refuses). */
  readModel: ReadModelReader
  setObjectFieldDrafts: (updater: (current: Record<string, Record<string, unknown>>) => Record<string, Record<string, unknown>>) => void
  objectFieldDraftsRef: MutableRefObject<Record<string, Record<string, unknown>>>
  draftField: (key: string, field: string, fallback: unknown) => unknown
  /** Targets waiting on a created object's draft panel, keyed by panel id (APP-2). */
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
  patchDraft: (key: string, field: string, value: unknown) => void
  saveObjectMutation: (request: SaveObjectRequest) => Promise<ObjectMutationReport>
  panelProjectName?: (panel: Extract<WorkspacePanel, { type: 'project' }>) => string
  projectReferenceLabel?: (id: string) => string
}

export function makeProjectPanelSave(ctx: RenameProjectContext) {
  const saveSpec = assembleKindSaveSpec('project', projectSaveHooks, ctx, { records: ctx.projectRecords, draftField: ctx.draftField })
  const saveContext = (): KindSaveContext<'project'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.projectRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
  const saveProjectRecord = trackedSave((record: ProjectRecord) => runKindSave(saveSpec, record, saveContext()))
  return {
    saveProjectRecord,
    projectPanelRoute: (projectId: string, panel: unknown, draftField: DraftFieldRead) => saveKindPanel(saveSpec, projectId, panel, {
      loadedRecord: (id) => loadedProject(ctx, id),
      save: saveProjectRecord,
      draftField,
    }),
  }
}
