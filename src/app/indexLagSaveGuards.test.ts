import { describe, expect, it, vi } from 'vitest'
import { createTask } from '../domain/markdown'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { ProjectRecord, TaskRecord, WorkspaceObject } from '../domain/types'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { createVaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import { createTestVault, seededProject } from '../test/testVaultFactory'
import { testReadModelReader, testReadModelView } from '../test/readModelTestClient'
import { createLocalObjectMergeHints } from '../services/localObjectMergeHints'
import { nextTaskSequenceInContext } from './objectSequenceReadModel'
import { projectNameAvailabilityFromReadModel } from './projectNameReadModel'
import { makeWorkspaceObjectMutations } from './workspaceObjectMutations'
import { shownAppError } from '../test/shownAppError'

// READ-3 Known gap: project-name availability and next sequence numbers decide
// from the index. When the index lags a file on disk, the save is what must
// catch the clash: a new object is created only if its file is absent, and the
// refusal is reported, never written over the file.

function mutationsOver(root: string, showAppError = vi.fn()) {
  const mutations = makeWorkspaceObjectMutations({
    vaultPath: root,
    vaultWriteCoordinator: createVaultWriteCoordinator(),
    setWorkspaceObjects: vi.fn(),
    setPersistedObjectIds: vi.fn(),
    workspaceObjectsRef: { current: [] as WorkspaceObject[] },
    persistedObjectIdsRef: { current: new Set<string>() },
    showAppError,
    setObjectFieldDrafts: vi.fn(),
    objectFieldDraftsRef: { current: {} },
    localObjectMergeHintsRef: { current: createLocalObjectMergeHints() },
  })
  return { mutations, showAppError }
}

describe('index lag is caught at save time (READ-3)', () => {
  it('a new project whose name the lagging index calls free is refused when its file exists, and reported', async () => {
    const existing = seededProject({ id: 'project_alpha', name: 'Alpha', description: 'Real data on disk' }) as ProjectRecord
    const vault = createTestVault({ objects: [{ kind: 'project', object: existing }] })
    vault.installElectronApi()
    const before = vault.readObjectFile('project', 'project_alpha')
    const laggingIndex = await createSqliteIndex() // has not indexed project_alpha yet

    expect(projectNameAvailabilityFromReadModel(testReadModelView(laggingIndex))('Alpha', {})).toBe('available')

    const { mutations, showAppError } = mutationsOver(vault.root)
    const blank: ProjectRecord = { ...existing, description: '', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' }
    await expect(mutations.persistWorkspaceObject('project', blank)).rejects.toThrow(/already exists/iu)
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'project/project_alpha.toml', message: expect.stringMatching(/already exists/iu) }), { supersedes: 'save' })
    expect(vault.readObjectFile('project', 'project_alpha')).toBe(before)
  })

  it('a sequence number the lagging index repeats only ties the order: both task files keep their data', async () => {
    const indexedOut = createTask('On disk, not indexed', { id: 'task_disk', projectId: 'project_alpha', sequence: 1 }) as TaskRecord
    const vault = createTestVault({ objects: [{ kind: 'task', object: indexedOut }] })
    vault.installElectronApi()
    const laggingIndex = await createSqliteIndex()
    const sequence = await nextTaskSequenceInContext(testReadModelReader(laggingIndex), { kind: 'project', id: 'project_alpha' }, [])
    expect(sequence).toBe(1)

    const { mutations } = mutationsOver(vault.root)
    await mutations.persistWorkspaceObject('task', createTask('New task', { id: 'task_new', projectId: 'project_alpha', sequence }))
    const onDisk = (id: string) => parseWorkspaceObjectForKind(vault.readObjectFile('task', id), 'task') as TaskRecord
    expect(onDisk('task_disk')).toMatchObject({ name: 'On disk, not indexed', sequence: 1 })
    expect(onDisk('task_new')).toMatchObject({ name: 'New task', sequence: 1 })
  })
})
