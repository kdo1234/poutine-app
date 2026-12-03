import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { schemaKindDraftFieldKeys } from '../domain/objectCreation'
import type { ObjectKind, ObjectKindRecordMap, PersonRecord, ProjectRecord, WorkspaceObject } from '../domain/types'
import { at } from '../test/at'
import { objectPanelObjectId } from '../platform/objectPanelIdentity'
import { vaultWriteTarget } from '../services/vaultWriteCoordinator'
import { createLocalObjectMergeHints } from '../services/localObjectMergeHints'
import { makeEmptyObjectMutationReport, type SaveObjectRequest } from './objectMutationCoordinator'
import { makeSchemaKindOrchestrators, type SchemaKindOrchestratorContext } from './orchestrators/schemaKindOrchestrators'
import { changedDraftValue, fieldsOf, fixedFieldKeys, goldenKinds, goldenRecord, lookupsFor, panelFor, schemaOf, type PanelLookups } from './panelContractFixtures'
import { useWorkspacePanelAutosave, type WorkspacePanelAutosaveInput } from './useWorkspacePanelAutosave'
import { autosaveDraftKeyForWorkspacePanel, baseDraftFieldsForPanel, hasAutosaveDraftChangesForWorkspacePanel, isTransientDraftField } from './workspacePanelDraft'
import { sampleValue } from '../domain/golden/goldenSamples'

// Plan 59 (card A2-2): the panel contracts of every kind, before any panel moves.
//  - panels.json: which draft keys each kind's panel has, which schema fields it does not draft, and each kind's field list
//    as the form reads it. `CFG_GOLDEN_UPDATE=1` rewrites it; a change needs a `Snapshot-Change:` trailer.
//  - the dirty rule: a draft that differs in one key is a change, the same value is not.
//  - close and flush: an edit in only one field is saved by a close and by a flush.
//  - the generic save (study, learnday, learnpack): a draft of one field is saved, and nothing else changes.
const update = process.env.CFG_GOLDEN_UPDATE === '1'
const panelsJson = `${import.meta.dirname}/../../tests/fixtures/cfg-golden/panels.json`

/** The record lists and names a kind's own panel rules read; every other kind reads none. */
const lookupOverrides: Partial<Record<ObjectKind, (record: WorkspaceObject) => Partial<PanelLookups>>> = {
  project: (record) => ({ panelProjectName: () => {
    const name = fieldsOf(record).name
    return typeof name === 'string' ? name : ''
  }, projectRecords: [record as ProjectRecord] }),
  person: (record) => ({ personRecords: [record as PersonRecord] }),
}

function contextFor(kind: (typeof goldenKinds)[number]) {
  const record = goldenRecord(kind)
  return { record, panel: panelFor(kind, record.id), lookups: lookupsFor(kind, record, lookupOverrides[kind]?.(record)) }
}

describe('panel contracts: the committed description of every panel', () => {
  it('matches tests/fixtures/cfg-golden/panels.json', () => {
    const drafts = Object.fromEntries(goldenKinds.map((kind) => {
      const { panel, lookups } = contextFor(kind)
      const draftKeys = Object.keys(baseDraftFieldsForPanel(panel, { draftFieldsByKey: {}, ...lookups }))
      const notDrafted = schemaOf(kind).fields.map((field) => field.key).filter((key) => !fixedFieldKeys.has(key) && !draftKeys.includes(key))
      return [kind, { draftKeys, notDrafted }]
    }))
    const fields = Object.fromEntries(goldenKinds.map((kind) => [kind, schemaOf(kind).fields.map((field) => ({
      key: field.key, label: field.label, type: field.type, control: field.ui.control, order: field.ui.order,
      required: field.required === true, panelHidden: field.ui.panelHidden === true,
    }))]))
    const text = `${JSON.stringify({ drafts, fields }, null, 2)}\n`
    if (update) {
      mkdirSync(dirname(panelsJson), { recursive: true })
      writeFileSync(panelsJson, text)
    }
    const recorded = JSON.parse(readFileSync(panelsJson, 'utf8')) as { drafts: Record<string, unknown>; fields: Record<string, unknown> }
    // Kinds the golden already names stay pinned. A kind it does not name yet is still described above.
    for (const kind of Object.keys(recorded.drafts)) {
      expect(drafts[kind], `${kind} drafts`).toEqual(recorded.drafts[kind])
      expect(fields[kind], `${kind} fields`).toEqual(recorded.fields[kind])
    }
    expect(Object.keys(drafts).sort()).toEqual([...goldenKinds].sort())
  })
})

describe.each(goldenKinds)('dirty rule: %s', (kind) => {
  const { panel, lookups } = contextFor(kind)
  const base = baseDraftFieldsForPanel(panel, { draftFieldsByKey: {}, ...lookups })
  const draftKey = autosaveDraftKeyForWorkspacePanel(panel, lookups)

  it.each(Object.keys(base).filter((key) => !isTransientDraftField(key)))('a draft that differs in %s alone is a change, the same value is not', (key) => {
    const changed = hasAutosaveDraftChangesForWorkspacePanel(panel, { draftFieldsByKey: { [draftKey]: { [key]: changedDraftValue(base[key]) } }, ...lookups })
    const same = hasAutosaveDraftChangesForWorkspacePanel(panel, { draftFieldsByKey: { [draftKey]: { [key]: base[key] } }, ...lookups })
    expect([changed, same]).toEqual([true, false])
  })
})

describe.each(goldenKinds)('an edit in only one field is saved: %s', (kind) => {
  const { panel, lookups } = contextFor(kind)
  const base = baseDraftFieldsForPanel(panel, { draftFieldsByKey: {}, ...lookups })
  const key = Object.keys(base).find((candidate) => !isTransientDraftField(candidate))

  function mount(options: { save?: () => unknown; coordinator?: WorkspacePanelAutosaveInput['vaultWriteCoordinator'] } = {}) {
    if (!key) throw new Error(`${kind} has no drafted field`)
    const drafts: Record<string, Record<string, unknown>> = { [autosaveDraftKeyForWorkspacePanel(panel, lookups)]: { [key]: changedDraftValue(base[key]) } }
    const save = vi.fn(options.save)
    const input: WorkspacePanelAutosaveInput = {
      workspacePanels: [panel],
      workspacePanelsRef: { current: [panel] },
      stateForWorkspacePanel: (candidate) => ({ dirty: hasAutosaveDraftChangesForWorkspacePanel(candidate, { draftFieldsByKey: drafts, ...lookups }), valid: true }),
      saveWorkspacePanelDraft: save,
      saveWorkspacePanelDraftRef: { current: () => undefined },
      objectAutosaveTimersRef: { current: {} },
      objectFieldDraftsRef: { current: drafts },
      localObjectMergeHintsRef: { current: createLocalObjectMergeHints() },
      isWorkspaceObjectPersisted: () => true,
      lookups,
      markObjectSaveAttempted: vi.fn(),
      transcription: { recordingStartedTranscriptIds: new Set(), stopAllTranscriptionActivity: vi.fn(async () => undefined) },
      vaultWriteCoordinator: options.coordinator ?? { flush: vi.fn(async () => undefined) },
    }
    return { save, ...renderHook(() => useWorkspacePanelAutosave(input)) }
  }

  it('a flush (quit, vault switch, sync) saves it', async () => {
    const { save, result } = mount()
    await act(async () => { await result.current.flushUnsavedData('quit') })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('a close saves it', () => {
    const { save, result } = mount()
    act(() => { result.current.saveWorkspacePanelBeforeClose(panel) })
    expect(save).toHaveBeenCalledTimes(1)
  })

  describe('a late save held by a failed write (FEAT-PANEL-SAVING)', () => {
    const objectId = objectPanelObjectId(panel)
    const failing = (target: string) => {
      let failed = 0
      return {
        flush: async () => { failed = 1 },
        failedWriteCount: () => failed,
        failureSince: (asked: string, since: number) => asked === target && failed > since ? 'EACCES: permission denied' : undefined,
      }
    }
    it('is held, with the reason, when its own object failed to save', async () => {
      const { result } = mount({ save: async () => undefined, coordinator: failing(vaultWriteTarget(panel.type as ObjectKind, objectId ?? '')) })
      await expect(result.current.saveWorkspacePanelBeforeClose(panel)).rejects.toThrow('EACCES: permission denied')
    })
    it('is not held by another path\'s failed write', async () => {
      const { result } = mount({ save: async () => undefined, coordinator: failing('task:some_other_task') })
      await expect(result.current.saveWorkspacePanelBeforeClose(panel)).resolves.toBeUndefined()
    })
  })
})

function genericSaveContract<K extends 'study' | 'learnday' | 'learnpack'>(kind: K) {
  describe(`the generic save: ${kind}`, () => {
    const record = goldenRecord(kind)
    it.each(schemaKindDraftFieldKeys(kind))('a draft of %s alone is saved, and no other field changes', async (key) => {
      const field = schemaOf(kind).fields.find((candidate) => candidate.key === key)
      if (!field) throw new Error(`no field ${key}`)
      const edit = sampleValue(kind, field, 'b')
      const saved: SaveObjectRequest[] = []
      const context = {
        workspaceReady: true,
        records: [record],
        draftField: (_id: string, draftKey: string, fallback: unknown) => (draftKey === key ? edit : fallback),
        saveObjectMutation: vi.fn(async (request: SaveObjectRequest) => { saved.push(request); return makeEmptyObjectMutationReport() }),
        showAppError: vi.fn(),
        openPanel: vi.fn(),
      } as unknown as SchemaKindOrchestratorContext<K>
      const orchestrators = makeSchemaKindOrchestrators(kind, context)
      expect(orchestrators.draftSave(record as unknown as ObjectKindRecordMap[K])).toBe(true)
      await vi.waitFor(() => expect(saved).toHaveLength(1))
      const written = fieldsOf(at(saved, 0).object)
      expect(written[key]).toEqual(edit)
      for (const [other, value] of Object.entries(fieldsOf(record))) {
        if (other === key || other === 'updatedAt') continue
        expect(written[other], `${kind}.${other} after a draft of ${key}`).toEqual(value)
      }
    })
  })
}

genericSaveContract('study')
genericSaveContract('learnday')
genericSaveContract('learnpack')
