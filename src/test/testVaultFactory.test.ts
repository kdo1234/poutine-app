import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { loadFullVaultForReindex as loadVault } from '../services/vault'
import {
  createSeededTestVault,
  createTestVault,
  seedObjectRecords,
  seededPerson,
  seededTask,
  testVaultDirectories,
} from './testVaultFactory'
import { inboxProjectId } from '../domain/inboxProject'
import { queryGlobalSearchRowsFromDb } from '../services/readModel/queries'
import { testReadModelDb } from './readModelTestDb'
import { testDeviceIndex } from './deviceIndexTestService'

describe('test vault factory', () => {
  it('creates the source-of-truth vault structure and cleans it up', () => {
    const vault = createTestVault()

    for (const directory of testVaultDirectories) {
      expect(existsSync(vault.paths[directory])).toBe(true)
    }
    expect(vault.readObjectFile('project', inboxProjectId)).toContain('system = true')

    const root = vault.root
    vault.cleanup()
    expect(existsSync(root)).toBe(false)
  })

  it('seeds and reads persisted workspace objects, chats, settings, and assets', async () => {
    const vault = createSeededTestVault({
      settings: { 'best.toml': 'format = "poutine.settings.v1"\n' },
      assets: { 'clip.txt': 'asset body' },
    })
    vault.installElectronApi()

    expect(vault.readObjectFile('person', 'person_00000001')).toContain('firstName = "Susie"')
    expect(vault.listChatFiles()).toHaveLength(1)
    expect(vault.readFile('settings/best.toml')).toContain('poutine.settings.v1')
    expect(vault.readFile('assets/clip.txt')).toBe('asset body')

    const loaded = await loadVault(vault.root)
    expect(loaded.errors).toEqual([])
    expect(loaded.objects.map((object) => object.id)).toEqual(expect.arrayContaining([
      inboxProjectId,
      'person_00000001',
      'project_00000001',
      'task_00000001',
      'note_00000001',
    ]))
  })

  it('builds shared seeded object records for UI tests', () => {
    const records = seedObjectRecords({
      task: { name: 'Shared task seed' },
      note: false,
      page: { name: 'Planning page' },
    })

    expect(records.map((record) => record.kind)).toEqual(['person', 'project', 'task', 'transcript', 'paper'])
    expect(records.find((record) => record.kind === 'task')?.object).toEqual(expect.objectContaining({ name: 'Shared task seed' }))
    expect(records.find((record) => record.kind === 'paper')?.object).toEqual(expect.objectContaining({ name: 'Planning page' }))
  })

  it('builds a real SQLite index from seeded vault files and survives FTS punctuation input', async () => {
    const vault = createTestVault({
      objects: [
        { kind: 'person', object: seededPerson({ firstName: 'Ava', lastName: 'O"Neil' }) },
        { kind: 'task', object: seededTask({ name: 'Review FTS punctuation: quotes + parenthesis?' }) },
      ],
    })
    vault.installElectronApi()

    const { index, errors } = await vault.rebuildIndex()

    expect(errors).toEqual([])
    expect(queryGlobalSearchRowsFromDb(testReadModelDb(index), 'punctuation quotes parenthesis').map((row) => row.id)).toContain('task_00000001')
    expect(() => queryGlobalSearchRowsFromDb(testReadModelDb(index), '"unterminated OR (')).not.toThrow()
    // The test's device index built the vault too (an index that exists before the window boots).
    expect(await testDeviceIndex().host.indexed(vault.root)).not.toBeNull()
  })

  it('initializes Git and exposes real status/history for persisted changes', () => {
    const vault = createTestVault({ git: true })
    vault.writeObject('task', seededTask({ name: 'Committed task' }))

    expect(vault.gitStatus()).toContain('task/')

    vault.commitAll('Commit seeded task')

    expect(vault.gitStatus()).toBe('')
    expect(vault.gitLog()).toContain('Commit seeded task')
  })

  it('reports corrupt persisted objects through vault loading errors', async () => {
    const vault = createTestVault()
    vault.writeCorruptFile('task/task_corrupt.toml')
    vault.installElectronApi()

    const loaded = await loadVault(vault.root)

    expect(loaded.objects.map((object) => object.id)).toEqual([inboxProjectId])
    expect(loaded.errors).toEqual([
      expect.objectContaining({
        path: expect.stringContaining('task/task_corrupt.toml'),
      }),
    ])
  })

  it('maps an Electron API root alias to the temporary vault and rejects path escapes', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    const api = vault.installElectronApi()

    await expect(api.writeFile('/vault/note/alias-note.md', 'Alias note body')).resolves.toEqual({ ok: true })

    expect(vault.readFile('note/alias-note.md')).toBe('Alias note body')
    expect(await api.readFile('/vault/note/alias-note.md')).toBe('Alias note body')
    expect((await api.listMarkdown('/vault')).map((file) => file.path)).toContain('/vault/note/alias-note.md')
    await expect(api.writeFile('/vault/../outside.md', 'outside')).rejects.toThrow(/not trusted/i)
    await expect(api.readFile('/vault2/note/alias-note.md')).rejects.toThrow(/outside test vault/i)
  })

  it('rejects listing a root the session does not trust, like main\'s IPC (TEST-4)', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    const api = vault.installElectronApi()
    try {
      for (const list of [api.listFiles, api.listMarkdown, api.listChatFiles, api.listEvalFiles]) {
        await expect(list('/elsewhere')).rejects.toThrow(/not trusted/u)
      }
      // A path named only in app settings is not a grant. The real handler rejects it.
      api.readAppSettings.mockResolvedValue({ vaultPath: '/from-settings' })
      await expect(api.listMarkdown('/from-settings')).rejects.toThrow(/not trusted/u)
      expect((await api.listMarkdown('/vault')).length).toBeGreaterThan(0)
      await expect(api.gitHistory('/elsewhere')).rejects.toThrow(/not trusted/u)
      await expect(api.gitHistory('/vault')).resolves.toEqual({ ok: true, entries: [], hasMore: false })
      await expect(api.objectGitRestoreStatus('/vault', '/vault/note/missing.md')).resolves.toEqual({ ok: false, reason: 'no-repository' })
    } finally {
      vault.cleanup()
    }
  })

  it('emits observable vault change callbacks with vault-relative paths', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    const api = vault.installElectronApi()
    const onChange = vi.fn()
    const unsubscribe = api.onVaultChanged(onChange)

    await api.writeFile('/vault/task/task_change.toml', 'format = "poutine.task.v1"\nid = "task_change"\n')
    await api.deleteFile('/vault/task/task_change.toml')
    unsubscribe()
    await api.writeFile('/vault/task/task_after_unsubscribe.toml', 'format = "poutine.task.v1"\nid = "task_after_unsubscribe"\n')

    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenNthCalledWith(1, '/vault', {
      root: '/vault',
      relativePath: 'task/task_change.toml',
      event: 'change',
      source: 'local-ui',
    })
    expect(onChange).toHaveBeenNthCalledWith(2, '/vault', {
      root: '/vault',
      relativePath: 'task/task_change.toml',
      event: 'unlink',
      source: 'local-ui',
    })
  })

  it('reads vault git history through the real handler', async () => {
    const vault = createTestVault({ rootAlias: '/vault' })
    const api = vault.installElectronApi()
    vault.initGit()
    vault.writeFile('note/history.md', 'one')
    vault.commitAll('Record history')

    const page = await api.gitHistory('/vault')

    expect(page.ok).toBe(true)
    if (page.ok) expect(page.entries.some((entry) => entry.subject === 'Record history')).toBe(true)
  })
})
