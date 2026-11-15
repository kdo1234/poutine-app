// @vitest-environment node
import { appErrorText } from '../../domain/appNotices'
import type { AppErrorEntry } from '../../services/vaultFileErrorMessage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inboxProjectName, isInboxProjectId } from '../../domain/inboxProject'
import type { ProjectRecord, WorkspaceObject } from '../../domain/types'
import { captureWrites, emptyCapture, expectSameWrite, flush, goldenDraftField, goldenNow, goldenVaultId, type GoldenCapture } from '../../test/kindSaveGolden'
import { fakeReadModelReader } from '../../test/readModelTestClient'
import { failedReport, projectRecordFixture } from '../../test/recordFixtures'
import { createPendingTargetStore } from '../pendingReferenceTargets'
import type { PendingSingleReferenceTarget } from '../../components/panelComposition'
import { bindVaultDeletedLocally } from '../../services/localObjectMergeHints'
import type { RenameProjectContext } from '../orchestrators/projectOrchestrators'
import { objectReferenceResolutionFor } from '../objectReferenceResolution'
import { projectNameAvailabilityFromReadModel } from '../projectNameReadModel'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { buildProjectSaveModel } from '../projectSaveModel'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import { projectNameUncheckedMessage } from '../../domain/projectNameAvailability'
import { draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { saveObjectMutationRequest, mutationFailure } from '../objectMutationCoordinator'
import { vaultWriteFailureEntry } from '../../services/vaultFileErrorMessage'
import { kindSaveFields, runKindSave, saveKindPanel, type KindSaveContext } from '../orchestrators/kindSave'
import { blankProjectRecord, projectSaveHooks, type ProjectSaveHookContext } from './project.save'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'

const projectSaveSpec = (ctx: ProjectSaveHookContext) => assembleKindSaveSpec('project', projectSaveHooks, ctx, { records: [], draftField: () => undefined })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(goldenNow) })
afterEach(() => { vi.useRealTimers(); bindVaultDeletedLocally(goldenVaultId, null) })

// The old save, frozen: the body of makeRenameProject and persistProjectRenameBatch before D1e.
type OldRenameProjectContext = RenameProjectContext & { projectParticipantIdsFor: (projectKey: string, record?: ProjectRecord) => string[] }
function oldRenameProject(ctx: OldRenameProjectContext) {
  /** Fills the field whose "Add project" opened this project's draft panel
   *  (its provisional id until the name gives it its own), and only that one. */
  function populatePendingSingleReference(projectId: string) {
    const target = ctx.pendingSingleReferenceTargets.take([`project:${projectId}`])
    if (!target || target.refKind !== 'project') return
    ctx.patchDraft(target.recordId, target.draftFieldName, projectId)
  }

  /** Saves (and renames) the project panel for `projectId`: the saved project's id, or
   *  the id an unsaved panel was opened with, which is the project's id for life and keys its draft (APP-2).
   *  The project is found by that id only, never by a name (two projects can share one,
   *  and a rename changes it); '' saves a new project with no panel. Resolves once the
   *  save is dispatched (true) or refused (false). */
  return async function renameProject(projectId: string, nextName: string): Promise<boolean> {
    const trimmed = nextName.trim()
    const existing = ctx.projectRecords.find((project) => project.id === projectId)
    const currentName = existing?.name ?? ''
    if (!ctx.workspaceReady) return false
    if (isInboxProjectId(existing?.id) && trimmed !== inboxProjectName) {
      ctx.setObjectSaveErrors((current) => ({ ...current, [projectId]: `${inboxProjectName} is a system project and cannot be renamed.` }))
      return false
    }
    if (!trimmed) {
      ctx.setObjectSaveErrors((current) => ({ ...current, [projectId]: 'Enter a project name.' }))
      return false
    }
    const now = new Date().toISOString()
    // The drafts as they are now: a closing panel discards them while the read model answers.
    const drafts = draftFieldSnapshot(ctx.draftField)
    // The whole-vault name check and the saved project (its reference ids), answered through the client.
    const { nameStatus, project: resolvedProject } = await resolveReadModelView(ctx.readModel, (view) => {
      const projectNameAvailability = projectNameAvailabilityFromReadModel(view)
      const status = projectNameAvailability(trimmed, { selfId: existing?.id, selfName: currentName })
      if (status === 'unknown' || status === 'taken') return { nameStatus: status, project: null }
      const saveDeps = {
        draftField: drafts,
        references: objectReferenceResolutionFor(view),
        projectNameAvailability,
        projectParticipantIdsFor: ctx.projectParticipantIdsFor,
      }
      return { nameStatus: status, project: buildProjectSaveModel({ existingProject: existing, projectId, currentName, nextName: trimmed, draftKey: projectId, now }, saveDeps).nextProject }
    })
    if (draftSaveLostToLocalDelete(projectId, ctx.sessionVaultId)) return false
    if (nameStatus === 'unknown') {
      ctx.setObjectSaveErrors((current) => ({ ...current, [projectId]: projectNameUncheckedMessage }))
      return false
    }
    if (nameStatus === 'taken') {
      ctx.setObjectSaveErrors((current) => ({ ...current, [projectId]: `Another project is already named ${trimmed}.` }))
      return false
    }
    if (!resolvedProject) return false
    ctx.clearObjectEditorState(projectId, projectId)
    void persistProjectRenameBatch(ctx, resolvedProject, existing, {
      onPersisted: () => populatePendingSingleReference(resolvedProject.id),
    })
    return true
  }
}

async function persistProjectRenameBatch(
  ctx: OldRenameProjectContext,
  projectObject: ProjectRecord,
  existing: ProjectRecord | undefined,
  callbacks: { onPersisted?: () => void; onFailed?: () => void } = {},
) {
  const report = await ctx.saveManyObjectMutations({
    source: 'orchestrator',
    mutations: [
      saveObjectMutationRequest({
        kind: 'project' as const,
        object: projectObject,
        ...(existing ? { previous: existing } : {}),
        errorPath: vaultPathForObject('project', projectObject.id),
      }),
    ],
  })
  const failed = mutationFailure(report)
  if (failed) {
    callbacks.onFailed?.()
    ctx.showAppError(vaultWriteFailureEntry(failed.path ?? vaultPathForObject('project', projectObject.id), failed))
    return
  }
  callbacks.onPersisted?.()
}


// ---- project: the real old save (renameProject) against the spec, on a stable id (S5). ----

const projectAlias: Record<string, string> = {}
const ownerId = 'person_260101_aaaa'
const memberId = 'person_260101_bbbb'
const parentId = 'project_260101_bbbb'
const id = 'project_260101_aaaa'
type ProjectOptions = { loaded?: boolean; ready?: boolean; taken?: boolean; fail?: Parameters<typeof captureWrites>[1]; pending?: boolean }

function projectHarness(capture: GoldenCapture, record: ProjectRecord, drafts: Record<string, unknown>, options: ProjectOptions = {}) {
  const records = options.loaded === false ? [] : [record]
  const pendingSingleReferenceTargets = createPendingTargetStore<PendingSingleReferenceTarget>()
  if (options.pending) pendingSingleReferenceTargets.set(`project:${record.id}`, { recordId: 'task_owner', draftFieldName: 'projectId', refKind: 'project' } as PendingSingleReferenceTarget)
  const draftField = goldenDraftField(drafts, projectAlias)
  const readModel = fakeReadModelReader({ objectIdsWithTitle: ({ title }) => (options.taken && title === 'Taken' ? ['project_260101_cccc'] : []) })
  return {
    workspaceReady: options.ready !== false,
    sessionVaultId: goldenVaultId,
    projectRecords: records,
    readModel,
    draftField,
    projectParticipantIdsFor: (_key: string, base?: ProjectRecord) => {
      const value = draftField(_key, 'members', base?.members ?? [])
      return Array.isArray(value) ? [...new Set(value.filter((entry) => typeof entry === 'string' && entry.startsWith('person_')))] : []
    },
    pendingSingleReferenceTargets,
    patchDraft: (...args: unknown[]) => capture.other.push(['patchDraft', ...args]),
    setObjectSaveErrors: (updater: (current: Record<string, string>) => Record<string, string>) => capture.other.push(['saveError', updater({})]),
    clearObjectEditorState: (...args: unknown[]) => capture.other.push(['clearEditorState', ...args]),
    setObjectFieldDrafts: () => undefined,
    objectFieldDraftsRef: { current: {} },
    setSelectedObjectId: () => undefined,
    setActiveWorkspaceTabId: () => undefined,
    setActiveRightWorkspaceTabIds: () => undefined,
    setFocusedWorkspacePanelId: () => undefined,
    setRightWorkspaceTabGroups: () => undefined,
    setWorkspacePanels: () => undefined,
    ...captureWrites(capture, options.fail),
  }
}
type ProjectHarness = ReturnType<typeof projectHarness>
const saveContext = (ctx: ProjectHarness): KindSaveContext<'project'> => ({ workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records: ctx.projectRecords, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError })
const base = (patch: Partial<ProjectRecord> = {}): ProjectRecord => projectRecordFixture({ id, name: 'Alpha', description: 'About', favorite: false, members: [memberId], system: undefined, ...patch } as Partial<ProjectRecord>)

async function bothProject(record: ProjectRecord, drafts: Record<string, unknown>, options: ProjectOptions = {}) {
  const before = emptyCapture()
  const after = emptyCapture()
  const oldCtx = projectHarness(before, record, drafts, options)
  const existing = options.loaded === false ? undefined : record
  const nextName = oldCtx.draftField(id, 'name', existing?.name ?? '') as string
  before.result = await oldRenameProject(oldCtx as unknown as OldRenameProjectContext)(record.id, nextName)
  const newCtx = projectHarness(after, record, drafts, options)
  const spec = projectSaveSpec(newCtx as never)
  const panelRecord = existing ?? spec.blankRecord?.(record.id) as ProjectRecord
  after.result = await runKindSave(spec, panelRecord, saveContext(newCtx))
  await flush()
  return { before, after }
}

describe('project: old save and spec write the same bytes on a stable id', () => {
  it.each<[string, Partial<ProjectRecord>, Record<string, unknown>]>([
    ['no drafts', {}, {}],
    ['name trimmed', {}, { name: '  Beta  ' }],
    ['description', {}, { description: 'New' }],
    ['description emptied', {}, { description: '' }],
    ['favorite on', {}, { favorite: true }],
    ['owner picked', {}, { ownerId }],
    ['owner cleared', { ownerId }, { ownerId: '' }],
    ['owner unpicked text saves nothing', { ownerId }, { ownerId: 'typed' }],
    ['members set', {}, { members: [ownerId, memberId] }],
    ['members emptied', {}, { members: [] }],
    ['parent picked', {}, { parentProjectId: parentId }],
    ['parent cleared', { parentProjectId: parentId }, { parentProjectId: '' }],
    ['planted machine draft stays out', { system: true } as Partial<ProjectRecord>, { system: false }],
  ])('%s', async (_name, patch, drafts) => {
    const { before, after } = await bothProject(base(patch), drafts)
    expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true })
    expect(after.writes).toHaveLength(1)
  })
  it('a missing description saves as empty', async () => {
    const { before, after } = await bothProject(base({ description: undefined } as unknown as Partial<ProjectRecord>), {})
    expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true })
    expect(after.writes[0]?.object).toMatchObject({ name: 'Alpha' })
    expect(after.writes[0]?.object).not.toHaveProperty('description') // whenEmpty = "absent": the old save wrote ''
  })
  it('a new project: the panel id, no previous', async () => {
    const { before, after } = await bothProject({ ...blankProjectRecord(id, goldenNow.toISOString()) }, { name: 'Fresh' }, { loaded: false })
    expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true })
    expect(after.writes[0]?.object.id).toBe(id)
    expect(after.writes[0]?.previous).toBeUndefined()
  })
  it('empty name: refused with the message', async () => {
    const { before, after } = await bothProject(base(), { name: '   ' })
    expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true })
    expect(after.result).toBe(false)
    expect(after.other[0]).toEqual(['saveError', { [id]: 'Enter a project name.' }])
  })
  it('a taken name: refused with the message', async () => {
    const { before, after } = await bothProject(base(), { name: 'Taken' }, { taken: true })
    expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true })
    expect(after.result).toBe(false)
  })
  it('closed vault', async () => { const { before, after } = await bothProject(base(), {}, { ready: false }); expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true }) })
  it('deleted here: refused silently, even with a taken name', async () => {
    bindVaultDeletedLocally(goldenVaultId, () => true)
    const { before, after } = await bothProject(base(), { name: 'Taken' }, { taken: true })
    expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true })
    expect(after.other).toEqual([])
    expect(after.writes).toHaveLength(0)
  })
  it('a pending reference is filled after the write', async () => {
    const { before, after } = await bothProject(base(), {}, { pending: true })
    expectSameWrite(before, after, { compareSource: false, emptyIsAbsent: true })
    expect(after.other).toContainEqual(['patchDraft', 'task_owner', 'projectId', id])
  })
  it('a failed write: the same text, on the same path', async () => {
    const fail = () => failedReport('write failed', { path: `project/${id}.toml` }, { kind: 'project', objectId: id })
    const { before, after } = await bothProject(base(), { name: 'Beta' }, { fail })
    expect(after.result).toBe(before.result)
    const shown = (run: GoldenCapture) => {
      const entry = (run.errors[0] as [AppErrorEntry])[0]
      return { path: entry.subject.path, message: appErrorText(entry) }
    }
    expect(shown(after)).toEqual(shown(before))
  })
  it('the Inbox: can not be renamed, and saves under its own name', async () => {
    const inbox = base({ id: 'project_inbox', name: inboxProjectName } as Partial<ProjectRecord>)
    const key = 'project_inbox'
    const refused = emptyCapture()
    const ctx = projectHarness(refused, inbox, { name: 'Renamed' })
    refused.result = await runKindSave(projectSaveSpec(ctx as never), inbox, saveContext(ctx))
    expect(refused.result).toBe(false)
    expect(refused.writes).toHaveLength(0)
    expect(refused.other[0]).toEqual(['saveError', { [key]: `${inboxProjectName} is a system project and cannot be renamed.` }])
    const spaced = emptyCapture()
    const again = projectHarness(spaced, inbox, { name: ` ${inboxProjectName} ` })
    spaced.result = await runKindSave(projectSaveSpec(again as never), inbox, saveContext(again))
    await flush()
    expect(spaced.result).toBe(true)
    expect((spaced.writes[0]?.object as WorkspaceObject & { name: string }).name).toBe(inboxProjectName)
  })
  it('the route: a project not loaded saves under the label its panel shows, a new one with no name', async () => {
    const after = emptyCapture()
    const ctx = projectHarness(after, base(), {}, { loaded: false })
    const spec = projectSaveSpec({ ...ctx, panelProjectName: () => 'Shown label' } as never)
    const save = (record: ProjectRecord) => runKindSave(spec, record, saveContext(ctx))
    const deps = { loadedRecord: () => undefined, save, draftField: ctx.draftField }
    await saveKindPanel(spec, id, { type: 'project' }, deps)
    await flush()
    expect((after.writes[0]?.object as ProjectRecord).name).toBe('Shown label')
    const blank = emptyCapture()
    const again = projectHarness(blank, base(), {}, { loaded: false })
    const newSpec = projectSaveSpec({ ...again, panelProjectName: () => id } as never)
    await expect(saveKindPanel(newSpec, id, { type: 'project' }, { loadedRecord: () => undefined, save: (record: ProjectRecord) => runKindSave(newSpec, record, saveContext(again)), draftField: again.draftField })).rejects.toThrow('The save was refused.')
    await flush()
    expect(blank.writes).toHaveLength(0)
    expect(blank.other[0]).toEqual(['saveError', { [id]: 'Enter a project name.' }])
  })
  it('the field list', () => expect(kindSaveFields('project')).toEqual([{ key: 'name', type: 'text', trim: true }, { key: 'description', type: 'text', whenEmpty: 'absent' }, { key: 'favorite', type: 'boolean' },
    { key: 'ownerId', type: 'reference', references: 'person', whenEmpty: 'absent' }, { key: 'members', type: 'list', items: 'ids', references: 'person', whenEmpty: 'absent' },
    { key: 'parentProjectId', type: 'reference', references: 'project', whenEmpty: 'absent' }]))
})
