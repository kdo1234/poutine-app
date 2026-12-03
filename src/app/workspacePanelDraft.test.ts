// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  isUnsavedDraftObjectPanel,
  autosaveDraftKeyForWorkspacePanel,
  autosaveModeForWorkspacePanel,
  autosaveSignatureForWorkspacePanel,
  baseDraftFieldsForPanel,
  hasAutosaveDraftChangesForWorkspacePanel,
  panelFieldProblems,
  panelFieldStateKey,
  saveWorkspacePanelDraft,
  stateForWorkspacePanel,
} from './workspacePanelDraft'
import type { WorkspacePanel } from './types'
import { objectKinds } from '../domain/objectKindConfig'
import { objectPanelIdKey } from '../platform/objectPanelIdentity'
import { freeTextFieldKeys, objectSchemas } from '../domain/objectSchemas'
import { paperRecord, sourceRecord, taskRecord } from '../test/recordFixtures'
import { at } from '../test/at'
import { kindMapFixture } from '../test/kindMapFixture'
import type { ObjectKind } from '../domain/types'
import type { EditorStates } from './objectStateHelperDeps'
import { forgetOpenedDraft, rememberOpenedDraft } from './openedDrafts'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { recordWithDefaults } from '../domain/newRecord'
import { makePersonPanelRoute } from './orchestrators/personOrchestrators'
import type { PersonSaveHookContext } from './kindHooks/person.save'

type StateDeps = Parameters<typeof stateForWorkspacePanel>[1]
type SaveDeps = Parameters<typeof saveWorkspacePanelDraft>[1]

function deps(draftFieldsByKey: Record<string, Record<string, unknown> | undefined>) {
  return {
    draftFieldsByKey,
    panelPersonName: (_panel: Extract<WorkspacePanel, { type: 'person' }>) => 'Alex B',
    panelProjectName: (_panel: Extract<WorkspacePanel, { type: 'project' }>) => 'Project 1',
  }
}

function stateDeps(overrides: Partial<Omit<StateDeps, 'editorStates'>> & { editorStates?: Partial<EditorStates> } = {}): StateDeps {
  return {
    panelArg: (kind: ObjectKind, id: string) => (kind === 'person' || kind === 'project' ? id : vi.fn() as never) as never,
    draftField: (_id: string, _key: string, fallback: unknown) => fallback,
    isWorkspaceObjectPersisted: () => false,
    ...overrides,
    // A test names the kinds it reads; every other kind's state is a mock.
    editorStates: kindMapFixture<EditorStates>(() => vi.fn() as never, overrides.editorStates),
  }
}

/** The person route over a `renamePerson` stand-in: the real panel route (src/app/kindHooks/person.save.ts). */
function personRouteOver(renamePerson: PersonSaveHookContext['renamePerson']) {
  return makePersonPanelRoute({ renamePerson, records: [], draftField: () => undefined })
}

function saveDeps(overrides: Partial<SaveDeps> = {}): SaveDeps {
  return {
    recordForPanel: vi.fn() as never,
    save: vi.fn(),
    personPanelRoute: vi.fn(),
    projectPanelRoute: vi.fn(),
    saveById: vi.fn(),
    draftField: vi.fn((_key, _field, fallback) => fallback),
    ...overrides,
  }
}

describe('workspace panel autosave classification', () => {
  it('a new person being typed into is autosaved debounced: its blank base holds even once the panel has a name label', () => {
    const panel: WorkspacePanel = { id: 'person:person_new', vaultId: 'vault_test', type: 'person', personId: 'person_new' }
    const draftFieldsByKey = { person_new: { firstName: 'Alex', lastName: '', favorite: false } }
    expect(autosaveModeForWorkspacePanel(panel, deps(draftFieldsByKey) as never)).toBe('debounced')
  })

  it('an unloaded project panel reads clean while its draft only echoes the blank base, and debounced on a typed name or description', () => {
    const panel: WorkspacePanel = { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' }
    const echo = { project_1: { name: 'Project 1', description: '', favorite: false, members: [], ownerId: '', parentProjectId: '' } }
    expect(hasAutosaveDraftChangesForWorkspacePanel(panel, deps(echo) as never)).toBe(false)
    const typed = { project_1: { ...echo.project_1, name: 'Project 1b', description: 'About' } }
    expect(autosaveModeForWorkspacePanel(panel, deps(typed) as never)).toBe('debounced')
  })

  it('derives draft keys from object panel ids (person and project drafts by id, never by name; a new project by its provisional id)', () => {
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' },
      deps({}),
    )).toBe('task_1')
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'transcript:transcript_1', vaultId: 'vault_test', type: 'transcript', transcriptId: 'transcript_1' },
      deps({}),
    )).toBe('transcript_1')
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' },
      deps({}),
    )).toBe('person_alex')
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' },
      deps({}),
    )).toBe('')
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
      deps({}),
    )).toBe('project_1')
    // Two unsaved "New project" panels: each keyed by its own provisional id (APP-2).
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'project:project_prov_a', vaultId: 'vault_test', type: 'project', projectId: 'project_prov_a' },
      deps({}),
    )).toBe('project_prov_a')
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'project:project_prov_b', vaultId: 'vault_test', type: 'project', projectId: 'project_prov_b' },
      deps({}),
    )).toBe('project_prov_b')
    expect(autosaveDraftKeyForWorkspacePanel(
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
      deps({}),
    )).toBe('')
  })

  it('every panel\'s draft key is its object id', () => {
    for (const kind of objectKinds) {
      const panel = { id: `${kind}:obj_1`, vaultId: 'vault_test', type: kind, [objectPanelIdKey(kind)]: 'obj_1' } as unknown as WorkspacePanel
      expect(autosaveDraftKeyForWorkspacePanel(panel, deps({})), kind).toBe('obj_1')
    }
  })

  it('dispatches object panel editor state by object kind', () => {
    const task = taskRecord({ id: 'task_1', name: 'Task', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false })
    const panelArg = vi.fn((kind: ObjectKind, id: string) => (kind === 'person' ? id : task))
    const taskEditorState = vi.fn(() => ({ dirty: true, valid: true }))
    const personEditorState = vi.fn(() => ({ dirty: true, valid: false }))

    expect(stateForWorkspacePanel(
      { id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' },
      stateDeps({
        panelArg: panelArg as never,
        editorStates: {
          task: taskEditorState,
          person: personEditorState,
        },
      }),
    )).toEqual({ dirty: true, valid: true })

    expect(panelArg).toHaveBeenCalledWith('task', 'task_1')
    expect(taskEditorState).toHaveBeenCalledWith(task)
    expect(stateForWorkspacePanel({ id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' }, stateDeps({
      panelArg: panelArg as never,
      editorStates: {
        task: taskEditorState,
        person: personEditorState,
      },
    }))).toEqual({ dirty: true, valid: false })
    expect(personEditorState).toHaveBeenCalledWith('')
    expect(stateForWorkspacePanel({ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }, stateDeps({
      panelArg: panelArg as never,
      editorStates: {
        task: taskEditorState,
      },
    }))).toEqual({ dirty: false, valid: false })
  })

  it('debounces typing in card, schedule and report panels and saves toggles at once', () => {
    const cases = [
      [{ id: 'card:card_1', vaultId: 'vault_test', type: 'card', cardId: 'card_1' }, 'card_1', { front: 'Q', back: 'A' }, { suspended: true }],
      [{ id: 'routine:routine_1', vaultId: 'vault_test', type: 'routine', routineId: 'routine_1' }, 'routine_1', { name: 'Daily', cron: '0 9 * * *', prompt: 'Brief me' }, { enabled: false }],
      [{ id: 'report:report_1', vaultId: 'vault_test', type: 'report', reportId: 'report_1' }, 'report_1', { title: 'Weekly', body: 'Notes' }, null],
    ] as const
    for (const [panel, key, typed, toggled] of cases) {
      expect(autosaveModeForWorkspacePanel(panel as WorkspacePanel, deps({ [key]: typed }))).toBe('debounced')
      if (toggled) expect(autosaveModeForWorkspacePanel(panel as WorkspacePanel, deps({ [key]: { ...typed, ...toggled } }))).toBe('immediate')
    }
  })

  it.each(objectKinds)('debounces typing in every schema free-text field of a %s panel', (kind) => {
    const panel = { id: `${kind}:x_1`, vaultId: 'vault_test', type: kind, [objectPanelIdKey(kind)]: 'x_1' } as unknown as WorkspacePanel
    const key = autosaveDraftKeyForWorkspacePanel(panel, deps({}))
    const typedFields = freeTextFieldKeys(objectSchemas[kind])
    expect(typedFields.length).toBeGreaterThan(0)
    for (const field of typedFields) {
      expect(autosaveModeForWorkspacePanel(panel, deps({ [key]: { [field]: 'typed text' } })), `${kind}.${field}`).toBe('debounced')
    }
    // A non-text change (pin toggle) still saves at once.
    expect(autosaveModeForWorkspacePanel(panel, deps({ [key]: { [at(typedFields, 0)]: 'typed text', pinned: true } }))).toBe('immediate')
  })

  it('debounces typing a team name and description', () => {
    const panel = { id: 'team:team_1', vaultId: 'vault_test', type: 'team', teamId: 'team_1' } as WorkspacePanel
    expect(autosaveModeForWorkspacePanel(panel, deps({ team_1: { name: 'Core', description: 'Owners' } }))).toBe('debounced')
  })

  it('debounces free-text field edits', () => {
    expect(autosaveModeForWorkspacePanel(
      { id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' },
      deps({ task_1: { name: 'Draft title' } }),
    )).toBe('debounced')
    expect(autosaveModeForWorkspacePanel(
      { id: 'note:note_1', vaultId: 'vault_test', type: 'note', noteId: 'note_1' },
      deps({ note_1: { body: 'Draft body' } }),
    )).toBe('debounced')
    expect(autosaveModeForWorkspacePanel(
      { id: 'page:paper_1', vaultId: 'vault_test', type: 'paper', paperId: 'paper_1' },
      {
        ...deps({ paper_1: { name: 'Draft page' } }),
        recordForPanel: () => paperRecord() as never,
      },
    )).toBe('debounced')
    expect(autosaveModeForWorkspacePanel(
      { id: 'source:source_1', vaultId: 'vault_test', type: 'source', sourceId: 'source_1' },
      {
        ...deps({ source_1: { name: 'Draft source' } }),
        recordForPanel: () => sourceRecord({ id: 'source_1', name: 'Source', mediaType: 'web', uri: 'https://example.com', createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false }) as never,
      },
    )).toBe('debounced')
    expect(autosaveModeForWorkspacePanel(
      { id: 'source:source_1', vaultId: 'vault_test', type: 'source', sourceId: 'source_1' },
      {
        ...deps({ source_1: { uri: 'https://example.com/updated' } }),
        recordForPanel: () => sourceRecord({ id: 'source_1', name: 'Source', mediaType: 'web', uri: 'https://example.com', createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false }) as never,
      },
    )).toBe('debounced')
    expect(autosaveModeForWorkspacePanel(
      { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
      deps({ 'project_1': { name: 'Draft project', favorite: false } }),
    )).toBe('debounced')
  })

  it('saves structured edits immediately', () => {
    expect(autosaveModeForWorkspacePanel(
      { id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' },
      deps({ task_1: { name: 'Draft title', urgent: true } }),
    )).toBe('immediate')
    expect(autosaveModeForWorkspacePanel(
      { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
      deps({ 'project_1': { members: ['person_alex'] } }),
    )).toBe('immediate')
    expect(autosaveModeForWorkspacePanel(
      { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
      deps({ 'project_1': { favorite: true } }),
    )).toBe('immediate')
    expect(autosaveModeForWorkspacePanel(
      { id: 'page:paper_1', vaultId: 'vault_test', type: 'paper', paperId: 'paper_1' },
      {
        ...deps({ paper_1: { date: '2026-06-06' } }),
        recordForPanel: () => paperRecord() as never,
      },
    )).toBe('immediate')
    expect(autosaveModeForWorkspacePanel(
      { id: 'page:paper_1', vaultId: 'vault_test', type: 'paper', paperId: 'paper_1' },
      {
        ...deps({ paper_1: { project: 'Project 2' } }),
        recordForPanel: () => paperRecord() as never,
      },
    )).toBe('immediate')
    expect(autosaveModeForWorkspacePanel(
      { id: 'source:source_1', vaultId: 'vault_test', type: 'source', sourceId: 'source_1' },
      {
        ...deps({ source_1: { mediaType: 'pdf' } }),
        recordForPanel: () => sourceRecord({ id: 'source_1', name: 'Source', mediaType: 'web', uri: 'https://example.com', createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false }) as never,
      },
    )).toBe('immediate')
  })

  it('does not save transient chooser input immediately', () => {
    expect(autosaveModeForWorkspacePanel(
      { id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' },
      deps({ task_1: { name: 'Draft title', assigneeInput: 'Riley' } }),
    )).toBe('debounced')
    expect(autosaveModeForWorkspacePanel(
      { id: 'task:task_1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' },
      deps({ task_1: { name: 'Draft title', assignees: ['person_riley'], assigneeInput: '' } }),
    )).toBe('immediate')
  })

  it('creates a signature from the active panel draft', () => {
    expect(autosaveSignatureForWorkspacePanel(
      { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' },
      deps({ 'person_alex': { firstName: 'Casey' } }),
    )).toBe(JSON.stringify({ firstName: 'Casey' }))
  })

  it('detects actual draft changes instead of treating open panels as changed', () => {
    const panel: WorkspacePanel = { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' }
    const personRecords = [{
      id: 'person_alex',
      firstName: 'Alex',
      lastName: 'B',
      favorite: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }]

    expect(hasAutosaveDraftChangesForWorkspacePanel(panel, { ...deps({}), personRecords })).toBe(false)
    expect(hasAutosaveDraftChangesForWorkspacePanel(panel, {
      ...deps({ 'person_alex': { firstName: 'Alex', lastName: 'B', favorite: false } }),
      personRecords,
    })).toBe(false)
    expect(hasAutosaveDraftChangesForWorkspacePanel(panel, {
      ...deps({ 'person_alex': { firstName: 'Casey', lastName: 'B', favorite: false } }),
      personRecords,
    })).toBe(true)
  })

  it('builds base draft fields from the shared object panel id', () => {
    const task = taskRecord({ status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false, id: 'task_saved', name: 'Saved task' })
    const recordForPanel = vi.fn(() => task)

    expect(baseDraftFieldsForPanel(
      { id: 'task:task_saved', vaultId: 'vault_test', type: 'task', taskId: 'task_saved' },
      { ...deps({}), recordForPanel: recordForPanel as never },
    )).toMatchObject({ name: 'Saved task', status: 'open' })

    expect(recordForPanel).toHaveBeenCalledWith('task', 'task_saved')
  })

  it('builds a project panel base draft from its own project, not another project with the same name', () => {
    const projectRecords = [
      recordWithDefaults('project', { id: 'project_other', name: 'Project 1', description: 'Other project', members: [], favorite: true, createdAt: '', updatedAt: '' }),
      recordWithDefaults('project', { id: 'project_1', name: 'Project 1', description: 'This project', members: [], favorite: false, createdAt: '', updatedAt: '' }),
    ]

    expect(baseDraftFieldsForPanel(
      { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
      { ...deps({}), projectRecords },
    )).toMatchObject({ name: 'Project 1', description: 'This project', favorite: false })
  })
})

describe('panelFieldProblems (SAVE-VALID)', () => {
  const newTask: WorkspacePanel = { id: 'task:task_new', vaultId: 'vault_test', type: 'task', taskId: 'task_new' }
  const blankTask = () => createBlankObjectRecord('task', { id: 'task_new' })

  it('names an emptied task name from the panel\'s draft, and nothing once the name holds a letter', () => {
    const lookups = { ...deps({ task_new: { name: '', urgent: true } }), recordForPanel: (() => blankTask()) as never }
    expect(panelFieldProblems(newTask, lookups)).toEqual([{ field: 'name', label: 'Name', message: 'Name must not be empty.' }])
    expect(panelFieldProblems(newTask, { ...lookups, draftFieldsByKey: { task_new: { name: 'A', urgent: true } } })).toEqual([])
  })

  it('names a new person\'s empty first name from its blank base, and none for a panel that is not an object\'s', () => {
    const person: WorkspacePanel = { id: 'person:person_new', vaultId: 'vault_test', type: 'person', personId: 'person_new' }
    expect(panelFieldProblems(person, deps({ person_new: { lastName: 'B' } })).map((problem) => problem.message)).toEqual(['First name must not be empty.'])
    expect(panelFieldProblems({ id: 'browser', vaultId: 'vault_test', type: 'browser' } satisfies WorkspacePanel, deps({}))).toEqual([])
  })

  it('keys a panel\'s field state by its kind and object id', () => {
    expect(panelFieldStateKey(newTask)).toBe('task:task_new')
    expect(panelFieldStateKey({ id: 'browser', vaultId: 'vault_test', type: 'browser' } satisfies WorkspacePanel)).toBe('')
  })
})

describe('stateForWorkspacePanel over every object kind', () => {
  it("every object kind's panel state runs through editorStates with its panelArg", () => {
    for (const kind of objectKinds) {
      const state = { dirty: true, valid: kind.length % 2 === 0 }
      const editor = vi.fn(() => state)
      const arg = { marker: kind }
      const panelArg = vi.fn(() => arg)
      const panel = { id: `${kind}:obj_1`, vaultId: 'vault_test', type: kind, [objectPanelIdKey(kind)]: 'obj_1' } as unknown as WorkspacePanel
      const result = stateForWorkspacePanel(panel, stateDeps({ panelArg: panelArg as never, editorStates: { [kind]: editor } }))
      expect(panelArg, kind).toHaveBeenCalledWith(kind, 'obj_1')
      expect(editor, kind).toHaveBeenCalledWith(arg)
      expect(result.valid, kind).toBe(state.valid)
    }
  })
})

describe('saveWorkspacePanelDraft', () => {
  it('saves task panels through the shared object id dispatcher', () => {
    const task = taskRecord({ name: 'Task', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false, id: 'task_saved' })
    const recordForPanel = vi.fn(() => task)
    const save = vi.fn()

    saveWorkspacePanelDraft(
      { id: 'task:task_saved', vaultId: 'vault_test', type: 'task', taskId: 'task_saved' },
      saveDeps({
        recordForPanel: recordForPanel as never,
        save,
      }),
    )

    expect(recordForPanel).toHaveBeenCalledWith('task', 'task_saved')
    expect(save).toHaveBeenCalledWith('task', task)
  })

  const loadedRecordPanels = [
    { kind: 'team', panel: { id: 'team:team_1', vaultId: 'vault_test', type: 'team', teamId: 'team_1' } },
    { kind: 'card', panel: { id: 'card:card_1', vaultId: 'vault_test', type: 'card', cardId: 'card_1' } },
    { kind: 'routine', panel: { id: 'routine:routine_1', vaultId: 'vault_test', type: 'routine', routineId: 'routine_1' } },
    { kind: 'report', panel: { id: 'report:report_1', vaultId: 'vault_test', type: 'report', reportId: 'report_1' } },
    // KIND-1: generated generic-panel kinds autosave without a hand-kept kind list.
    { kind: 'learnday', panel: { id: 'learnday:learnday_1', vaultId: 'vault_test', type: 'learnday', learndayId: 'learnday_1' } },
    { kind: 'learnpack', panel: { id: 'learnpack:learnpack_1', vaultId: 'vault_test', type: 'learnpack', learnpackId: 'learnpack_1' } },
  ] as const

  function loadedRecordSaveDeps(loaded: boolean) {
    const saveLoadedRecord = vi.fn()
    const loadedRecord = vi.fn((_kind: string, id: string) => (loaded ? { id } as never : undefined))
    return { saveLoadedRecord, deps: { loadedRecord, saveLoadedRecord } }
  }

  it.each(loadedRecordPanels)('autosaves $kind panels with the loaded record and its drafts', ({ kind, panel }) => {
    const { saveLoadedRecord, deps } = loadedRecordSaveDeps(true)

    saveWorkspacePanelDraft(panel as WorkspacePanel, saveDeps(deps))

    expect(saveLoadedRecord).toHaveBeenCalledWith(kind, { id: `${kind}_1` })
  })

  it.each(loadedRecordPanels)('does not autosave a $kind panel whose record is not loaded yet', ({ panel }) => {
    const { saveLoadedRecord, deps } = loadedRecordSaveDeps(false)

    saveWorkspacePanelDraft(panel as WorkspacePanel, saveDeps(deps))

    expect(saveLoadedRecord).not.toHaveBeenCalled()
  })

  it('forces an unsaved person panel save from first and last name drafts and returns the generated panel id', () => {
    const renamePerson = vi.fn(() => 'person:person_alex_b')

    const savedPanelId = saveWorkspacePanelDraft(
      { id: 'person:', vaultId: 'vault_test', type: 'person', personId: '' },
      saveDeps({
        personPanelRoute: personRouteOver(renamePerson),
        draftField: vi.fn((key, field, fallback) => {
          if (key === '' && field === 'firstName') return 'Alex'
          if (key === '' && field === 'lastName') return 'B'
          return fallback
        }),
      }),
    )

    expect(renamePerson).toHaveBeenCalledWith({ personId: undefined, firstName: 'Alex', lastName: 'B' })
    expect(savedPanelId).toBe('person:person_alex_b')
  })

  it('returns a promise of the panel id while an async save resolves (a flush and a close wait on it)', async () => {
    const asyncPerson = saveWorkspacePanelDraft(
      { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' },
      saveDeps({ personPanelRoute: personRouteOver(vi.fn(async () => 'person:person_alex' as const)) }),
    )
    await expect(asyncPerson).resolves.toBe('person:person_alex')
    const refusedPerson = saveWorkspacePanelDraft(
      { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' },
      saveDeps({ personPanelRoute: personRouteOver(vi.fn(async () => false as const)) }),
    )
    // A refused save wrote nothing: it rejects so a close keeps the panel and its draft (W6a).
    await expect(refusedPerson).rejects.toThrow('The save was refused.')

    let dispatch: (saved: boolean) => void = () => undefined
    const task = taskRecord({ name: 'Task', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false, id: 'task_saved' })
    const asyncTask = saveWorkspacePanelDraft(
      { id: 'task:task_saved', vaultId: 'vault_test', type: 'task', taskId: 'task_saved' },
      saveDeps({ recordForPanel: vi.fn(() => task) as never, save: vi.fn(() => new Promise<boolean>((resolve) => { dispatch = resolve })) }),
    )
    expect(asyncTask).toBeInstanceOf(Promise)
    dispatch(true)
    await expect(asyncTask).resolves.toBeUndefined()
  })

  it.each([
    ['resolves false', (): Promise<boolean> => Promise.resolve(false)],
    ['returns false', (): boolean => false],
  ] as const)('rejects a save refused at dispatch (it %s), so a close never takes it as written', async (_label, taskDraftSave) => {
    const task = taskRecord({ name: 'Task', status: 'open', assignees: [], urgent: false, createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false, id: 'task_saved' })
    const refused = saveWorkspacePanelDraft(
      { id: 'task:task_saved', vaultId: 'vault_test', type: 'task', taskId: 'task_saved' },
      saveDeps({ recordForPanel: vi.fn(() => task) as never, save: vi.fn(taskDraftSave) }),
    )
    await expect(refused).rejects.toThrow('The save was refused.')
  })

  it('saves existing person panels through the shared object id rename path', () => {
    const renamePerson = vi.fn(() => 'person:person_alex_b')

    saveWorkspacePanelDraft(
      { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' },
      saveDeps({
        personPanelRoute: personRouteOver(renamePerson),
        draftField: vi.fn((key, field, fallback) => {
          if (key === 'person_alex' && field === 'lastName') return 'Smithers'
          return fallback
        }),
      }),
    )

    // The panel's person id travels with the save so a same-name person is never the one edited.
    expect(renamePerson).toHaveBeenCalledWith({ personId: 'person_alex', lastName: 'Smithers' })
  })

  it('reads person drafts from the latest draft ref at save time', () => {
    const renamePerson = vi.fn(() => 'person:person_alex_b')

    saveWorkspacePanelDraft(
      { id: 'person:person_alex', vaultId: 'vault_test', type: 'person', personId: 'person_alex' },
      saveDeps({
        personPanelRoute: personRouteOver(renamePerson),
        draftField: vi.fn((key, field, fallback) => {
          if (key === 'person_alex' && field === 'lastName') return 'Old'
          return fallback
        }),
        draftFieldsByKeyRef: { current: { 'person_alex': { lastName: 'Smith' } } },
      }),
    )

    expect(renamePerson).toHaveBeenCalledWith({ personId: 'person_alex', lastName: 'Smith' })
  })

  it('reads project drafts from the latest draft ref at save time', () => {
    const projectPanelRoute = vi.fn()

    saveWorkspacePanelDraft(
      { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
      saveDeps({
        projectPanelRoute,
        draftField: vi.fn((key, field, fallback) => {
          if (key === 'Project 1' && field === 'name') return 'Stale Project'
          return fallback
        }),
        draftFieldsByKeyRef: { current: { 'Project 1': { name: 'Stale Project' }, 'project_1': { name: 'Latest Project' } } },
      }),
    )

    const draftField = projectPanelRoute.mock.calls[0]?.[2] as (key: string, field: string, fallback: unknown) => unknown
    expect(projectPanelRoute).toHaveBeenCalledWith('project_1', expect.objectContaining({ projectId: 'project_1' }), expect.any(Function))
    expect(draftField('project_1', 'name', 'Project 1')).toBe('Latest Project')
  })

  it('saves page panels through the page draft save dispatcher', () => {
    const page = paperRecord()
    const save = vi.fn()

    saveWorkspacePanelDraft(
      { id: 'page:paper_1', vaultId: 'vault_test', type: 'paper', paperId: 'paper_1' },
      saveDeps({
        recordForPanel: vi.fn(() => page) as never,
        save,
      }),
    )

    expect(save).toHaveBeenCalledWith('paper', page)
  })

  it('saves document panels through the document draft save dispatcher', () => {
    const document = sourceRecord({ id: 'source_1', name: 'Source', mediaType: 'web', uri: 'https://example.com', createdAt: '2026-06-05T12:00:00.000Z', updatedAt: '2026-06-05T12:00:00.000Z', pinned: false })
    const save = vi.fn()

    saveWorkspacePanelDraft(
      { id: 'source:source_1', vaultId: 'vault_test', type: 'source', sourceId: 'source_1' },
      saveDeps({
        recordForPanel: vi.fn(() => document) as never,
        save,
      }),
    )

    expect(save).toHaveBeenCalledWith('source', document)
  })

  it('does not direct-save project panels through object id dispatch', () => {
    const projectPanelRoute = vi.fn()

    saveWorkspacePanelDraft(
      { id: 'project:project_1', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
      saveDeps({ projectPanelRoute }),
    )

    expect(projectPanelRoute).toHaveBeenCalledWith('project_1', expect.objectContaining({ projectId: 'project_1' }), expect.any(Function))
  })
})

describe('schema-derived base drafts (KIND-2)', () => {
  const panel = { id: 'team:team_1', vaultId: 'vault_test', type: 'team', teamId: 'team_1' } as WorkspacePanel
  const team = { id: 'team_1', name: 'Platform', description: 'Infra', members: ['person_a'], leads: [], subteams: [], pinned: false, archived: false, createdAt: '', updatedAt: '' }
  const loadedRecord = (_kind: string, id: string) => (id === 'team_1' ? team as never : undefined)

  it('derives a generic kind\'s base draft from its schema fields', () => {
    expect(baseDraftFieldsForPanel(panel, { ...deps({}), loadedRecord })).toMatchObject({ name: 'Platform', description: 'Infra', members: ['person_a'] })
  })

  it('treats a draft equal to the saved record as unchanged, and a real edit as a change', () => {
    expect(hasAutosaveDraftChangesForWorkspacePanel(panel, { ...deps({ team_1: { name: 'Platform' } }), loadedRecord })).toBe(false)
    expect(hasAutosaveDraftChangesForWorkspacePanel(panel, { ...deps({ team_1: { name: 'Platform 2' } }), loadedRecord })).toBe(true)
    expect(autosaveModeForWorkspacePanel(panel, { ...deps({ team_1: { name: 'Platform 2', members: ['person_a'] } }), loadedRecord })).toBe('debounced')
  })
})

describe('isUnsavedDraftObjectPanel (a session never saves a tab whose draft it cannot restore)', () => {
  const newProject: WorkspacePanel = { id: 'project:project_new', vaultId: 'vault_a', type: 'project', projectId: 'project_new' }
  const deps = (overrides: Partial<Parameters<typeof isUnsavedDraftObjectPanel>[1]> = {}) => ({
    isPersisted: () => false,
    persistenceKnown: true,
    writeInFlight: () => false,
    draftFieldsByKey: { 'project_new': { name: '' } },
    ...overrides,
  })

  it('is a drafted object the vault does not hold and no write is saving', () => {
    expect(isUnsavedDraftObjectPanel(newProject, deps())).toBe(true)
    expect(isUnsavedDraftObjectPanel(newProject, deps({ isPersisted: () => true }))).toBe(false)
    expect(isUnsavedDraftObjectPanel(newProject, deps({ writeInFlight: () => true }))).toBe(false)
    expect(isUnsavedDraftObjectPanel(newProject, deps({ draftFieldsByKey: {} }))).toBe(false)
    expect(isUnsavedDraftObjectPanel({ id: 'list:tasks', vaultId: 'vault_a', type: 'list', section: 'tasks' }, deps())).toBe(false)
  })

  it('is never unsaved while the vault\'s persisted objects are unknown (the read model is down): the tab is kept', () => {
    // An existing object with open drafts: the empty set of persisted ids means "unknown", not "new".
    const existingTask: WorkspacePanel = { id: 'task:task_existing', vaultId: 'vault_a', type: 'task', taskId: 'task_existing' }
    const drafts = { task_existing: { name: 'Edited' } }
    expect(isUnsavedDraftObjectPanel(existingTask, deps({ draftFieldsByKey: drafts, persistenceKnown: false }))).toBe(false)
    expect(isUnsavedDraftObjectPanel(existingTask, deps({ draftFieldsByKey: drafts }))).toBe(true)
  })
})

describe('an opened draft panel', () => {
  const team = createBlankObjectRecord('team', { id: 'team_draft0001' })
  const panel: WorkspacePanel = { id: 'team:team_draft0001', vaultId: 'vault_test', type: 'team', teamId: team.id }
  const teamDeps = (overrides: Partial<Omit<StateDeps, 'editorStates'>> = {}) => stateDeps({
    panelArg: () => team as never,
    editorStates: {
      team: () => ({ dirty: true, valid: true }),
    },
    ...overrides,
  })

  it("untouched draft panel isn't dirty", () => {
    rememberOpenedDraft(team)
    expect(stateForWorkspacePanel(panel, teamDeps()).dirty).toBe(false)
    forgetOpenedDraft(team.id)
  })

  it('touched draft panel is dirty and saves the opened record with the edit', () => {
    rememberOpenedDraft(team)
    const touched = teamDeps({ draftField: (_id, key, fallback) => (key === 'name' ? 'Core' : fallback) })
    expect(stateForWorkspacePanel(panel, touched).dirty).toBe(true)
    const saveLoadedRecord = vi.fn()
    saveWorkspacePanelDraft(panel, saveDeps({ saveLoadedRecord, draftField: (_k, field, fallback) => (field === 'name' ? 'Core' : fallback) }))
    expect(saveLoadedRecord).toHaveBeenCalledWith('team', team)
    forgetOpenedDraft(team.id)
  })

  it('a persisted panel ignores the opened record', () => {
    rememberOpenedDraft(team)
    expect(stateForWorkspacePanel(panel, teamDeps({ isWorkspaceObjectPersisted: () => true })).dirty).toBe(true)
    forgetOpenedDraft(team.id)
  })
})
