// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { persistQuickEntryImport, type QuickEntryPersistenceDeps } from './quickEntryActions'
import { okReport, quickEntryFailedReport } from '../test/recordFixtures'
import { at } from '../test/at';
import { pendingSavesSettled } from './pendingSaves'

function deps(overrides: Partial<QuickEntryPersistenceDeps> = {}): QuickEntryPersistenceDeps {
  return {
    saveManyObjectMutations: vi.fn(async () => okReport()),
    vaultPath: '/vault',
    writeBinaryFile: vi.fn(async () => ({ ok: true })),
    readModel: null,
    currentUserId: '',
    ...overrides,
  }
}

describe('persistQuickEntryImport', () => {
  it('persists every imported task-list entry', async () => {
    const actions = deps()

    await expect(persistQuickEntryImport(actions, {
      kind: 'task-list',
      text: 'Alpha\nBeta',
    })).resolves.toBe(true)

    expect(actions.saveManyObjectMutations).toHaveBeenCalledTimes(1)
    const request = at((actions.saveManyObjectMutations as ReturnType<typeof vi.fn>).mock.calls, 0)[0]
    expect(request.source).toBe('quick-entry')
    expect(request.mutations).toHaveLength(2)
    const first = request.mutations[0].object
    const second = request.mutations[1].object
    expect(first).toMatchObject({ name: 'Alpha', projectId: 'project_inbox' })
    expect(second).toMatchObject({ name: 'Beta', projectId: 'project_inbox' })
    expect(request.mutations[0]).toMatchObject({ type: 'save', kind: 'task', errorPath: `task/${first.id}.toml` })
    expect(request.mutations[1]).toMatchObject({ type: 'save', kind: 'task', errorPath: `task/${second.id}.toml` })
  })

  it('saves a person the "Create person" row named in the same batch as the task assigned to it', async () => {
    const actions = deps()
    await persistQuickEntryImport(actions, {
      kind: 'task',
      text: 'Call about the lease',
      assignees: ['person_new'],
      created: [{ kind: 'person', id: 'person_new', name: 'Ava Doe' }],
    })
    const request = at((actions.saveManyObjectMutations as ReturnType<typeof vi.fn>).mock.calls, 0)[0]
    expect(request.mutations.map((mutation: { kind: string }) => mutation.kind)).toEqual(['person', 'task'])
    expect(request.mutations[0]).toMatchObject({ errorPath: 'person/person_new.toml', object: { id: 'person_new', firstName: 'Ava', lastName: 'Doe' } })
    expect(request.mutations[1].object).toMatchObject({ name: 'Call about the lease', assignees: ['person_new'] })
  })

  it('surfaces coordinator batch failures', async () => {
    const actions = deps({ saveManyObjectMutations: vi.fn(async () => quickEntryFailedReport('save beta failed')) })

    await expect(persistQuickEntryImport(actions, {
      kind: 'task-list',
      text: 'Alpha\nBeta',
    })).rejects.toThrow('save beta failed')
  })

  it('persists explicit project overrides through the shared import path', async () => {
    const actions = deps()

    await expect(persistQuickEntryImport(actions, {
      kind: 'task',
      text: 'Call Sam',
      projectId: 'project_alpha',
    })).resolves.toBe(true)

    const request = at((actions.saveManyObjectMutations as ReturnType<typeof vi.fn>).mock.calls, 0)[0]
    expect(request.mutations[0].object).toMatchObject({ name: 'Call Sam', projectId: 'project_alpha' })
  })

  it('writes note image assets through the shared import path before saving objects', async () => {
    const actions = deps()

    await expect(persistQuickEntryImport(actions, {
      kind: 'note',
      text: 'Screenshot note',
      imageDataUrl: 'data:image/png;base64,YWJj',
    })).resolves.toBe(true)

    expect(actions.writeBinaryFile).toHaveBeenCalledTimes(1)
    const assetCall = at((actions.writeBinaryFile as ReturnType<typeof vi.fn>).mock.calls, 0)
    expect(assetCall[0]).toMatch(/^\/vault\/note\/assets\/note_[a-z0-9]{8}\/image-clipping\.png$/)
    expect(assetCall[1]).toEqual(new Uint8Array([97, 98, 99]))
    const request = at((actions.saveManyObjectMutations as ReturnType<typeof vi.fn>).mock.calls, 0)[0]
    expect(request.mutations[0].object.body).toContain('![Image clipping](image-clipping.png)')
  })

  it('does not save the note object when image asset persistence fails', async () => {
    const actions = deps({ writeBinaryFile: vi.fn(async () => { throw new Error('asset write failed') }) })

    await expect(persistQuickEntryImport(actions, {
      kind: 'note',
      text: 'Screenshot note',
      imageDataUrl: 'data:image/png;base64,YWJj',
    })).rejects.toThrow('asset write failed')

    expect(actions.saveManyObjectMutations).not.toHaveBeenCalled()
  })

  it('does nothing for empty quick entry input', async () => {
    const actions = deps()

    await expect(persistQuickEntryImport(actions, { kind: 'note', text: '' })).resolves.toBe(false)

    expect(actions.saveManyObjectMutations).not.toHaveBeenCalled()
  })
})





describe('a quit waits for a capture still on its way to the write queue (E12)', () => {
  it('persistQuickEntryImport is held from the submit, through its asset write, until the save is dispatched', async () => {
    let releaseAsset: () => void = () => undefined
    const actions = deps({ writeBinaryFile: vi.fn(() => new Promise((resolve) => { releaseAsset = () => resolve({ ok: true }) })) })
    const answer = persistQuickEntryImport(actions, { kind: 'note', text: 'Read the photo', imageDataUrl: 'data:image/png;base64,YWJj' })
    let settled = false
    void pendingSavesSettled().then(() => { settled = true })
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    expect(settled).toBe(false)
    expect(actions.saveManyObjectMutations).not.toHaveBeenCalled()
    releaseAsset()
    await answer
    await pendingSavesSettled()
    expect(actions.saveManyObjectMutations).toHaveBeenCalledTimes(1)
  })
})
