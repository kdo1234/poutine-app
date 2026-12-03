import { afterEach, describe, expect, it } from 'vitest'
import { inboxProjectId, inboxProjectRecord } from '../domain/inboxProject'
import { vaultPathForObject } from '../domain/objectSchemas'
import { createTestVault } from '../test/testVaultFactory'
import { installMultiVaultApi } from '../test/multiVaultTestApi'
import { createMountedVaultSession, type MountedVaultSession } from './mountedVaultSession'
import { persistQuickEntryToMountedVault } from './quickEntryActions'
import { fakeReadModelReader, testReadModelReader } from '../test/readModelTestClient'
import { at } from '../test/at';
import { canonicalVaultRoot } from '../domain/vaultEventRouting'
import { slashPath } from '../domain/vaultPathIdentity'

let session: MountedVaultSession | null = null
afterEach(async () => {
  await session?.dispose()
  session = null
})

async function vault(vaultId: string) {
  const test = createTestVault({ objects: [] })
  test.writeSettings('settings.yaml', `format: poutine.settings.v1\nvaultId: ${vaultId}\nname: ${vaultId}\nsystemPrompt: ""\n`)
  await test.rebuildIndex()
  return test
}

describe('persistQuickEntryToMountedVault (M2 share destination)', () => {
  it('files a shared entry in the chosen mounted vault’s Inbox and nowhere else', async () => {
    const personal = await vault('vault_personal')
    const work = await vault('vault_work')
    const api = installMultiVaultApi([personal, work])
    session = createMountedVaultSession()
    await session.mount(personal.root)
    const runtime = await session.mount(work.root)
    api.accessLog.length = 0

    // The window's read model (primary scope), serving the destination vault's index too.
    const { index: workIndex } = await work.rebuildIndex()
    const readModel = testReadModelReader(null, { vaultId: 'vault_personal', others: { [runtime.vaultId]: workIndex } })
    const saved = await persistQuickEntryToMountedVault({
      runtime,
      readModel,
      currentUserId: '',
      writeBinaryFile: async () => { throw new Error('no image expected') },
    }, { text: 'Read the shared article', kind: 'task' })

    expect(saved).toBe(true)
    const workRoot = canonicalVaultRoot(work.root)
    expect(api.accessLog.filter((entry) => {
      const path = canonicalVaultRoot(entry.path)
      return path !== workRoot && !path.startsWith(`${workRoot}/`)
    })).toEqual([])
    const taskFiles = work.listFiles().filter((file) => slashPath(file.path).includes('/task/'))
    expect(taskFiles).toHaveLength(1)
    expect(work.readFile(at(taskFiles, 0).path)).toContain('Read the shared article')
    expect(work.readFile(vaultPathForObject('project', inboxProjectId))).toContain('Inbox')
    expect(personal.listFiles().filter((file) => slashPath(file.path).includes('/task/'))).toHaveLength(0)
  })

  it('keeps a project picked in that vault and creates the people the entry named there', async () => {
    const personal = await vault('vault_personal')
    const work = await vault('vault_work')
    installMultiVaultApi([personal, work])
    session = createMountedVaultSession()
    await session.mount(personal.root)
    const runtime = await session.mount(work.root)
    const { index: workIndex } = await work.rebuildIndex()
    const readModel = testReadModelReader(null, { vaultId: 'vault_personal', others: { [runtime.vaultId]: workIndex } })
    await persistQuickEntryToMountedVault({ runtime, readModel, currentUserId: '', writeBinaryFile: async () => undefined }, {
      text: 'Plan the launch',
      kind: 'task',
      projectId: 'project_work_launch',
      assignees: ['person_new'],
      created: [{ kind: 'person', id: 'person_new', name: 'Ava Doe' }],
    })
    const task = work.listFiles().find((file) => slashPath(file.path).includes('/task/'))
    expect(task && work.readFile(task.path)).toContain('projectId = "project_work_launch"')
    expect(work.readFile(vaultPathForObject('person', 'person_new'))).toContain('firstName = "Ava"')
  })

  it('never overwrites an Inbox the index does not know yet: create-if-absent (READ-3)', async () => {
    const work = await vault('vault_work')
    // The Inbox exists on disk (synced in) but the index has not caught up.
    work.writeObject('project', { ...inboxProjectRecord('2026-01-01T00:00:00.000Z'), description: 'My triage rules' })
    installMultiVaultApi([work])
    session = createMountedVaultSession()
    const runtime = await session.mount(work.root)

    // No index answer (not built yet, or lagging): it may not decide that the Inbox is absent.
    await persistQuickEntryToMountedVault({ runtime, readModel: fakeReadModelReader({}), currentUserId: '', writeBinaryFile: async () => undefined }, { text: 'Call Sam', kind: 'task' })
    await persistQuickEntryToMountedVault({ runtime, readModel: null, currentUserId: '', writeBinaryFile: async () => undefined }, { text: 'Call Sam', kind: 'task' })

    expect(work.readFile(vaultPathForObject('project', inboxProjectId))).toContain('My triage rules')
  })
})

