import { recordWithDefaults } from '../domain/newRecord'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestVault, seededNote, seededPerson, seededTask } from '../test/testVaultFactory'
import { inboxProjectId } from '../domain/inboxProject'
import { deleteWorkspaceObject, ensureInboxProject, loadFullVaultForReindex as loadVault, loadVaultFiles, moveVaultPath, saveWorkspaceObject } from './vault'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { taskRecordFixture } from '../test/recordFixtures'
import { conflictInboxRelativePath } from './localSaveConflictInbox'
import { at } from '../test/at';

describe('vault object file storage', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  function installFileVault(initialFiles: Record<string, string> = {}, includeListMarkdown = true) {
    const files: Record<string, string> = { ...initialFiles }
    const readFile = vi.fn(async (path: string) => {
      if (!files[path]) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
      return files[path]
    })
    const writeFile = vi.fn(async (path: string, content: string) => {
      files[path] = content
      return { ok: true as const }
    })
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile,
        writeFile,
        ...(includeListMarkdown
          ? { listMarkdown: vi.fn(async () => Object.keys(files).map((path) => ({ path, updatedAt: '2026-05-09T00:00:00.000Z' }))) }
          : {}),
      },
    })
    return { files, readFile, writeFile }
  }

  it('loads first-class object files from per-kind directories', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        listMarkdown: vi.fn(async () => [
          { path: '/vault/person/person_alex_example.toml', updatedAt: '2026-05-09T00:00:00.000Z' },
          { path: '/vault/note/note_00000001.md', updatedAt: '2026-05-09T00:01:00.000Z' },
        ]),
        readFile: vi.fn(async (path: string) => path.includes('/person/')
          ? [
              'format = "poutine.person.v1"',
              'id = "person_alex_example"',
              'createdAt = 2026-05-09T00:00:00.000Z',
              'updatedAt = 2026-05-09T00:00:00.000Z',
              'firstName = "Alex"',
              'lastName = "Example"',
              '',
            ].join('\n')
          : [
              '+++',
              'format = "poutine.note.v1"',
              'id = "note_00000001"',
              'createdAt = 2026-05-09T00:00:00.000Z',
              'updatedAt = 2026-05-09T00:00:00.000Z',
              '+++',
              'First note',
            ].join('\n')),
      },
    })

    const result = await loadVault('/vault')

    expect(result.objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'person_alex_example', firstName: 'Alex', lastName: 'Example' }),
      expect.objectContaining({ id: 'note_00000001', body: 'First note' }),
    ]))
    expect(result.sessions).toHaveLength(0)
  })

  it('rejects invalid object IDs while loading vault files', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        listMarkdown: vi.fn(async () => [
          { path: '/vault/project/project_Client Portal.toml', updatedAt: '2026-05-09T00:00:00.000Z' },
          // A note about the folder and an AppleDouble file are skipped without an error.
          { path: '/vault/project/README.md', updatedAt: '2026-05-09T00:00:00.000Z' },
          { path: '/vault/project/._project_client.toml', updatedAt: '2026-05-09T00:00:00.000Z' },
        ]),
        readFile: vi.fn(async () => [
          'format = "poutine.project.v1"',
          'id = "project_Client Portal"',
          'name = "Client Portal"',
          'description = ""',
          'createdAt = 2026-05-09T00:00:00.000Z',
          'updatedAt = 2026-05-09T00:00:00.000Z',
          '',
        ].join('\n')),
      },
    })

    const result = await loadVault('/vault')

    expect(result.objects).toHaveLength(0)
    expect(result.errors).toEqual([
      expect.objectContaining({
        path: '/vault/project/project_Client Portal.toml',
        message: 'project_Client Portal.toml is not named by an object id, so Poutine does not load it.',
      }),
    ])
  })

  it('requires object files to use the format implied by their vault directory', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        listMarkdown: vi.fn(async () => [
          { path: '/vault/task/task_00000001.toml', updatedAt: '2026-05-09T00:00:00.000Z' },
        ]),
        readFile: vi.fn(async () => [
          'format = "poutine.project.v1"',
          'id = "project_wrong_place"',
          'name = "Wrong place"',
          'description = ""',
          'members = []',
          'createdAt = 2026-05-09T00:00:00.000Z',
          'updatedAt = 2026-05-09T00:00:00.000Z',
          '',
        ].join('\n')),
      },
    })

    const result = await loadVault('/vault')

    expect(result.objects).toHaveLength(0)
    expect(result.errors).toEqual([
      expect.objectContaining({
        path: '/vault/task/task_00000001.toml',
        message: 'Expected object format "poutine.task.v1", found "poutine.project.v1".',
      }),
    ])
  })

  it('rejects object files with missing format fields while loading vault files', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async () => [
          'id = "task_00000001"',
          'name = "Missing format"',
          'status = "open"',
          'assignees = []',
          'urgent = false',
          'createdAt = 2026-05-09T00:00:00.000Z',
          'updatedAt = 2026-05-09T00:00:00.000Z',
          '',
        ].join('\n')),
      },
    })

    const result = await loadVaultFiles('/vault', ['/vault/task/task_00000001.toml'])

    expect(result.objects).toHaveLength(0)
    expect(result.invalidWorkspacePaths).toEqual(['/vault/task/task_00000001.toml'])
    expect(result.errors).toEqual([
      expect.objectContaining({
        path: '/vault/task/task_00000001.toml',
        message: 'Expected object format "poutine.task.v1", found missing format.',
        cause: 'parse',
      }),
    ])
  })

  it('reports a file that cannot be read with cause "read", apart from one that does not parse', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readFile: vi.fn(async () => { throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }) }) },
    })

    const result = await loadVaultFiles('/vault', ['/vault/learnpack/learnpack_ai.toml'])

    expect(result.objects).toHaveLength(0)
    expect(result.errors).toEqual([expect.objectContaining({ path: '/vault/learnpack/learnpack_ai.toml', cause: 'read', absent: true })])
  })

  it('marks a read absent only by the platform code, never by a message naming ENOENT (READ-2)', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readFile: vi.fn(async () => { throw new Error('ENOENT: no such file or directory') }) },
    })

    const result = await loadVaultFiles('/vault', ['/vault/learnpack/learnpack_ai.toml'])

    expect(result.errors).toEqual([expect.objectContaining({ cause: 'read' })])
    expect(result.errors[0]).not.toHaveProperty('absent')
  })

  it('ignores vault settings and eval artifact TOML while loading workspace content', async () => {
    const readFile = vi.fn(async (path: string) => {
      if (path === '/vault/person/person_alex.toml') return [
        'format = "poutine.person.v1"',
        'id = "person_alex"',
        'createdAt = 2026-05-09T00:00:00.000Z',
        'updatedAt = 2026-05-09T00:00:00.000Z',
        'firstName = "Alex"',
        'lastName = ""',
      ].join('\n')
      throw new Error(`Should not read ${path}`)
    })
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        listMarkdown: vi.fn(async () => [
          { path: '/vault/settings/official-task-extractor.toml', updatedAt: '2026-05-09T00:00:00.000Z' },
          { path: '/vault/eval-configs/test-gen/computer-vision.toml', updatedAt: '2026-05-09T00:00:00.000Z' },
          { path: '/vault/person/person_alex.toml', updatedAt: '2026-05-09T00:00:00.000Z' },
        ]),
        readFile,
      },
    })

    const result = await loadVault('/vault')

    expect(result.errors).toHaveLength(0)
    expect(result.objects).toEqual([expect.objectContaining({ id: 'person_alex' })])
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledWith('/vault/person/person_alex.toml')
  })

  it('writes object IDs into their TOML source files', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { writeFile },
    })

    await saveWorkspaceObject('/vault', 'project', recordWithDefaults('project', {
      id: 'project_client_portal',
      name: 'Client Portal',
      description: '',
      members: [],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
    }))

    expect(writeFile).toHaveBeenCalledWith(
      '/vault/project/project_client_portal.toml',
      expect.stringContaining('id = "project_client_portal"'),
    )
  })

  it('creates the Inbox project idempotently before loading vault files', async () => {
    const { writeFile } = installFileVault()

    const result = await loadVault('/vault')
    await ensureInboxProject('/vault')

    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledWith('/vault/project/project_inbox.toml', expect.stringContaining('system = true'))
    expect(result.objects).toEqual([expect.objectContaining({ id: inboxProjectId, name: 'Inbox', system: true })])
  })

  it('creates Inbox with ownerId when currentUserId is provided', async () => {
    const { writeFile } = installFileVault()

    await loadVault('/vault', 'person_alice')

    expect(writeFile).toHaveBeenCalledWith('/vault/project/project_inbox.toml', expect.stringContaining('ownerId = "person_alice"'))
  })

  it('backfills ownerId on existing Inbox when currentUserId is provided and ownerId is missing', async () => {
    const inboxToml = [
      'format = "poutine.project.v1"',
      `id = "${inboxProjectId}"`,
      'name = "Inbox"',
      'description = ""',
      'members = []',
      'pinned = true',
      'archived = false',
      'system = true',
      'createdAt = 2026-05-09T00:00:00.000Z',
      'updatedAt = 2026-05-09T00:00:00.000Z',
    ].join('\n')
    const { writeFile } = installFileVault({ [`/vault/project/${inboxProjectId}.toml`]: inboxToml }, false)

    await ensureInboxProject('/vault', 'person_bob')

    expect(writeFile).toHaveBeenCalledWith('/vault/project/project_inbox.toml', expect.stringContaining('ownerId = "person_bob"'))
  })

  it('never recreates an Inbox it cannot read: the error is reported and the file left alone (READ-2)', async () => {
    const inboxPath = `/vault/project/${inboxProjectId}.toml`
    const writeFile = vi.fn(async () => ({ ok: true as const }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async (path: string) => {
          if (path === inboxPath) throw new Error('EIO: i/o error, read')
          throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
        }),
        writeFile,
        listMarkdown: vi.fn(async () => [{ path: inboxPath, updatedAt: '2026-05-09T00:00:00.000Z' }]),
      },
    })

    const result = await loadVault('/vault', 'person_alice')

    expect(writeFile).not.toHaveBeenCalled()
    expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({ path: inboxPath, message: expect.stringContaining('EIO') })]))
  })

  it('leaves an Inbox that does not parse alone instead of replacing it', async () => {
    const inboxPath = `/vault/project/${inboxProjectId}.toml`
    const { writeFile, files } = installFileVault({ [inboxPath]: 'format = "poutine.project.v1"\nthis is = = not toml\n' }, false)

    await expect(ensureInboxProject('/vault', 'person_bob')).rejects.toThrow()

    expect(writeFile).not.toHaveBeenCalled()
    expect(files[inboxPath]).toContain('this is = = not toml')
  })

  it('a backfill of the Inbox ownerId writes the schema keys and puts the unknown field in the conflict inbox (SD5, D4)', async () => {
    const inboxPath = `/vault/project/${inboxProjectId}.toml`
    const { files } = installFileVault({
      [inboxPath]: [
        'format = "poutine.project.v1"',
        `id = "${inboxProjectId}"`,
        'name = "Inbox"',
        'description = ""',
        'members = []',
        'pinned = true',
        'archived = false',
        'system = true',
        'createdAt = 2026-05-09T00:00:00.000Z',
        'updatedAt = 2026-05-09T00:00:00.000Z',
        'futureField = "kept"',
        '',
      ].join('\n'),
    }, false)

    await ensureInboxProject('/vault', 'person_bob')

    expect(files[inboxPath]).toContain('ownerId = "person_bob"')
    expect(files[inboxPath]).not.toContain('futureField')
    const entry = at(JSON.parse(at(files, '/vault/.poutine/sync/conflict-inbox.json')) as Array<{ id: string; conflictCopyPath: string }>, 0)
    expect(entry.id).toBe(`dropped-fields:project/${inboxProjectId}.toml`)
    expect(JSON.parse(at(files, `/vault/${entry.conflictCopyPath}`)).remoteValue).toContain('futureField = "kept"')
  })

  it('a delete with no undo refuses a kind with assets and deletes a kind without', async () => {
    const deleteFile = vi.fn(async () => ({ ok: true }))
    const moveFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { deleteFile, moveFile } })

    await expect(deleteWorkspaceObject('/vault', 'note', 'note_00000001')).rejects.toThrow('no asset folders')
    expect(deleteFile).not.toHaveBeenCalled()

    await expect(deleteWorkspaceObject('/vault', 'report', 'report_00000001')).resolves.toEqual({ path: '/vault/report/report_00000001.md' })
    expect(deleteFile.mock.calls).toEqual([['/vault/report/report_00000001.md']])
    expect(moveFile).not.toHaveBeenCalled()
  })

  it('validates object IDs before writing object files', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { writeFile },
    })

    await expect(saveWorkspaceObject('/vault', 'project', recordWithDefaults('project', {
      id: 'project_Client Portal',
      name: 'Client Portal',
      description: '',
      members: [],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T00:00:00.000Z',
    }))).rejects.toThrow(/Invalid project id for canonical path/)
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('moves vault paths through the platform move API', async () => {
    const moveFile = vi.fn(async () => ({ ok: true as const }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { moveFile },
    })

    await expect(moveVaultPath('/vault', 'paper/paper_one.md', 'paper/paper_one.md')).resolves.toEqual({
      oldPath: '/vault/paper/paper_one.md',
      newPath: '/vault/paper/paper_one.md',
    })
    expect(moveFile).toHaveBeenCalledWith('/vault/paper/paper_one.md', '/vault/paper/paper_one.md')
  })

  it('loads mixed temporary vault content while filtering non-workspace config artifacts', async () => {
    const vault = createTestVault({
      objects: [
        { kind: 'person', object: seededPerson({ id: 'person_00000002', firstName: 'Lin', lastName: 'Worker' }) },
        { kind: 'task', object: seededTask({ id: 'task_00000002', name: 'Seeded observable task' }) },
        { kind: 'note', object: seededNote({ id: 'note_00000002', body: 'Temporary vault note body.' }) },
      ],
      files: {
        'sessions/meeting.md': 'format: poutine.session.v1\nid: session_00000001\ntitle: Meeting\n',
        'settings/official-task-extractor.toml': 'format = "poutine.task_extractor.v1"\n',
        'eval-configs/config.toml': 'format = "poutine.task_eval_config.v1"\n',
        'pairs/latest.json': '{"format":"poutine.task_eval_pairs.v1"}',
      },
    })
    vault.installElectronApi()

    const result = await loadVault(vault.root)

    expect(result.errors).toHaveLength(0)
    expect(result.objects.map((object) => object.id)).toEqual(expect.arrayContaining(['person_00000002', 'task_00000002', 'note_00000002']))
    expect(result.sessions).toEqual([])
    expect(window.poutine?.readFile).not.toHaveBeenCalledWith(expect.stringContaining('/settings/official-task-extractor.toml'))
    expect(window.poutine?.readFile).not.toHaveBeenCalledWith(expect.stringContaining('/eval-configs/config.toml'))
  })

  it('reports corrupt temporary vault files with path-specific errors and invalid paths', async () => {
    const vault = createTestVault({
      files: {
        'task/task_00000003.toml': 'format = "poutine.task.v1"\nid = [bad toml',
        'note/note_00000003.md': [
          '+++',
          'format = "poutine.note.v1"',
          'id = "note_00000003"',
          'people = []',
          'createdAt = 2026-05-09T00:00:00.000Z',
          'updatedAt = 2026-05-09T00:00:00.000Z',
          '+++',
          'Readable body',
        ].join('\n'),
      },
    })
    vault.installElectronApi()

    const result = await loadVaultFiles(vault.root, [
      `${vault.root}/task/task_00000003.toml`,
      `${vault.root}/note/note_00000003.md`,
      `${vault.root}/settings/ignored.toml`,
    ])

    expect(result.objects).toEqual([expect.objectContaining({ id: 'note_00000003', body: 'Readable body' })])
    expect(result.invalidWorkspacePaths).toEqual([`${vault.root}/task/task_00000003.toml`])
    expect(result.errors).toEqual([expect.objectContaining({
      path: `${vault.root}/task/task_00000003.toml`,
      message: expect.stringMatching(/parse|invalid|bad/i),
    })])
  })

  it('throws observable errors when Electron vault API methods are unavailable', async () => {
    Reflect.deleteProperty(window, 'poutine')

    await expect(saveWorkspaceObject('/vault', 'task', seededTask())).rejects.toThrow('Vault API is unavailable.')
    await expect(deleteWorkspaceObject('/vault', 'task', 'task_00000001')).rejects.toThrow('Vault API is unavailable.')
    await expect(moveVaultPath('/vault', 'paper/paper_one.md', 'paper/paper_one.md')).rejects.toThrow('Vault API does not support path moves.')
    await expect(loadVault('/vault')).resolves.toEqual(expect.objectContaining({
      errors: [expect.objectContaining({ path: '/vault', message: 'Vault API is unavailable.' })],
    }))
  })
})

// SD2: a copy of an object's file (`task_a 2.toml`) is never loaded as the object: it goes to
// the conflict inbox once; a file holding another id than its name is an error, not loaded.
describe('the loader applies the object identity rule (SD2)', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  const task = (id: string, name: string) => serializeWorkspaceObject('task', taskRecordFixture({ id, name }), { preserveUnknownFrom: null })
  const inboxPath = `/vault/${conflictInboxRelativePath}`

  function install(files: Record<string, string>) {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async (path: string) => {
          if (files[path] === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
          return files[path]
        }),
        writeFile: vi.fn(async (path: string, content: string) => {
          files[path] = content
          return { ok: true as const }
        }),
        listMarkdown: vi.fn(async () => Object.keys(files).filter((path) => !path.includes('/.poutine/')).map((path) => ({ path, updatedAt: '2026-05-09T00:00:00.000Z' }))),
      },
    })
  }

  it('loads only the original, records each copy in the inbox once, and refuses a file holding another id', async () => {
    const files: Record<string, string> = {
      '/vault/task/task_a.toml': task('task_a', 'Mine (this device)'),
      '/vault/task/task_a 2.toml': task('task_a', 'Theirs (other device)'),
      '/vault/task/task_b.toml': task('task_a', 'Renamed elsewhere'),
    }
    install(files)
    const loaded = await loadVault('/vault')
    expect(loaded.objects.filter((object) => object.id.startsWith('task_')).map((object) => (object as { name?: string }).name)).toEqual(['Mine (this device)'])
    expect(loaded.errors).toEqual([expect.objectContaining({ path: '/vault/task/task_b.toml', message: expect.stringMatching(/named task_b but holds task_a/u) })])
    const expected: unknown[] = [expect.objectContaining({ id: 'object-copy:task/task_a 2.toml', objectPath: 'task/task_a.toml', objectType: 'task', conflictCopyPath: 'task/task_a 2.toml', lifecycle: 'temporary', entryKind: 'object-copy', device: '' })]
    expect(JSON.parse(files[inboxPath] ?? '[]')).toEqual(expected)

    const scoped = await loadVaultFiles('/vault', ['/vault/task/task_a 2.toml'])
    expect(scoped).toMatchObject({ objects: [], errors: [], invalidWorkspacePaths: [] })
    expect(JSON.parse(files[inboxPath] ?? '[]')).toEqual(expected)
  })
})

