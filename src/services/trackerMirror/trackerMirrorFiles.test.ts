import { describe, expect, it } from 'vitest'
import { buildMirrorClashConflict } from '../../domain/trackerMirror/mirrorConflicts'
import { serializeMirrorRecords } from '../../domain/trackerMirror/mirrorLinks'
import type { MirrorLink, MirrorRunSummary } from '../../domain/trackerMirror/mirrorTypes'
import { emptyMirrorRunCounts } from '../../domain/trackerMirror/mirrorTypes'
import {
  appendMirrorRunLog,
  createFileMirrorConflictInbox,
  createFileMirrorCreateAttemptStore,
  createFileMirrorRecordStore,
  createFileMirrorStateStore,
  createFileMirrorTeamMapStore,
  loadMirrorLinks,
  parseMirrorRunLog,
  updateMirrorLinks,
  trackerMirrorRunLogRelativePath,
  type VaultTextFiles,
} from './trackerMirrorFiles'

function memoryFiles(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial))
  const writes: string[] = []
  const api: VaultTextFiles = {
    read: (path) => Promise.resolve(files.get(path) ?? null),
    writeIfUnchanged: (path, text, expected) => {
      if ((files.get(path) ?? null) !== expected) return Promise.resolve(false)
      writes.push(path)
      files.set(path, text)
      return Promise.resolve(true)
    },
    append: (path, text) => {
      files.set(path, (files.get(path) ?? '') + text)
      return Promise.resolve()
    },
  }
  return { api, files, writes }
}

const link: MirrorLink = {
  id: 'mirror_one',
  tracker: 'mock',
  siteUrl: 'http://127.0.0.1:4010',
  external: { projectKey: 'MOCK' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  createdAt: '2026-09-01T00:00:00Z',
}

function summary(overrides: Partial<MirrorRunSummary> = {}): MirrorRunSummary {
  return { linkId: 'mirror_one', startedAt: '2026-09-27T10:00:00Z', finishedAt: '2026-09-27T10:00:01Z', full: true, counts: emptyMirrorRunCounts(), openConflicts: 0, itemErrors: [], ...overrides }
}

describe('tracker mirror files', () => {
  it('keeps links in the synced settings file', async () => {
    const { api, files } = memoryFiles()
    await updateMirrorLinks(api, () => [link])
    expect(files.has('settings/tracker-mirror.json')).toBe(true)
    expect(await loadMirrorLinks(api)).toEqual([link])
  })

  it('writes records only when they changed', async () => {
    const { api, writes } = memoryFiles()
    const store = createFileMirrorRecordStore(api)
    const records = [{ taskId: 'task_a', externalId: '1', base: { title: 'A' } }]
    await store.save('mirror_one', records)
    await store.save('mirror_one', structuredClone(records))
    expect(writes).toEqual(['.poutine/tracker-mirror/records/mirror_one.json'])
    expect(await store.load('mirror_one')).toEqual(records)
  })

  it('never overwrites a records file another writer changed after the store read it (Z7)', async () => {
    const { api, files } = memoryFiles()
    const store = createFileMirrorRecordStore(api)
    expect(await store.load('mirror_one')).toEqual([])
    files.set('.poutine/tracker-mirror/records/mirror_one.json', 'written by another window')
    await expect(store.save('mirror_one', [{ taskId: 'task_a', externalId: '1', base: { title: 'A' } }])).rejects.toThrow(/changed while Poutine was saving it/)
    expect(files.get('.poutine/tracker-mirror/records/mirror_one.json')).toBe('written by another window')
  })

  it('adds clash entries to the existing conflict inbox without touching other entries', async () => {
    const other = { id: 'local-save:note/x.md', objectPath: 'note/x.md' }
    const { api, files } = memoryFiles({ '.poutine/sync/conflict-inbox.json': JSON.stringify([other]) })
    const inbox = createFileMirrorConflictInbox(api)
    const conflict = buildMirrorClashConflict({ link, taskId: 'task_a', field: 'title', base: 'A', local: 'B', remote: 'C', detectedAt: new Date('2026-09-27T10:00:00Z') })
    await inbox.record(conflict)
    await inbox.record(conflict)
    const entries = JSON.parse(files.get('.poutine/sync/conflict-inbox.json') ?? '[]') as Array<{ id: string }>
    expect(entries.map((entry) => entry.id)).toEqual([other.id, conflict.id])
    expect(JSON.parse(files.get(conflict.copyPath) ?? '{}')).toMatchObject({ field: 'name', remoteValue: '"C"' })
    expect(await inbox.openConflictIds()).toEqual(new Set([conflict.id]))
  })

  it('keeps device-local poll state and appends the run log', async () => {
    const { api, files } = memoryFiles()
    const state = createFileMirrorStateStore(api)
    await state.save({ mirror_one: { failures: 1, nextRunAt: 5 } })
    expect(await state.load()).toEqual({ mirror_one: { failures: 1, nextRunAt: 5 } })
    expect([...files.keys()].every((path) => path.startsWith('.poutine/'))).toBe(true)
    await appendMirrorRunLog(api, summary({ counts: { ...emptyMirrorRunCounts(), createdLocal: 2 } }))
    await appendMirrorRunLog(api, summary({ startedAt: '2026-09-27T10:05:00Z', error: 'offline', errorCode: 'network' }))
    const log = parseMirrorRunLog(`${files.get(trackerMirrorRunLogRelativePath) ?? ''}{"torn`, 10)
    expect(log.map((entry) => entry.startedAt)).toEqual(['2026-09-27T10:05:00Z', '2026-09-27T10:00:00Z'])
  })

  it('keeps learned external team refs device-local, per link', async () => {
    const { api, files } = memoryFiles()
    const store = createFileMirrorTeamMapStore(api)
    expect(await store.load('mirror_one')).toEqual({})
    await store.save('mirror_one', { team_design: { externalId: 'grp-1', name: 'Design' } })
    expect([...files.keys()]).toEqual(['.poutine/tracker-mirror/mirror_one-teams.json'])
    expect(await store.load('mirror_one')).toEqual({ team_design: { externalId: 'grp-1', name: 'Design' } })
    expect(await store.load('mirror_other')).toEqual({})
  })
})

describe('creates in flight (device-local write-ahead)', () => {
  it('keeps them per link under .poutine, rewrites only on change, and fails closed when unreadable (READ-2)', async () => {
    const { api, files, writes } = memoryFiles()
    const store = createFileMirrorCreateAttemptStore(api)
    expect(await store.load('mirror_one')).toEqual({})
    await store.save('mirror_one', { task_a: '2026-09-27T10:00:00.000Z' })
    await store.save('mirror_one', { task_a: '2026-09-27T10:00:00.000Z' })
    expect(writes).toEqual(['.poutine/tracker-mirror/mirror_one-creates.json'])
    expect(await store.load('mirror_one')).toEqual({ task_a: '2026-09-27T10:00:00.000Z' })
    files.set('.poutine/tracker-mirror/mirror_one-creates.json', '{ torn')
    await expect(store.load('mirror_one')).rejects.toThrow()
    const locked = { read: async () => { throw new Error('EACCES') }, writeIfUnchanged: async () => true }
    await expect(createFileMirrorCreateAttemptStore(locked).load('mirror_one')).rejects.toThrow('EACCES')
  })
})

describe('mirror records that cannot be read (READ-2)', () => {
  it('a records file in another format, or unreadable, is an error, never "no records"', async () => {
    const files = { read: async () => '{"format":"poutine.tracker-mirror-records.v9","records":[]}', writeIfUnchanged: async () => true }
    await expect(createFileMirrorRecordStore(files).load('mirror_one')).rejects.toThrow(/not a records file/)
    const duplicated = { read: async () => serializeMirrorRecords('mirror_one', [{ taskId: 'task_a', externalId: '1', base: {} }, { taskId: 'task_a', externalId: '2', base: {} }]), writeIfUnchanged: async () => true }
    await expect(createFileMirrorRecordStore(duplicated).load('mirror_one')).rejects.toThrow(/more than one record/)
    const locked = { read: async () => { throw new Error('EACCES') }, writeIfUnchanged: async () => true }
    await expect(createFileMirrorRecordStore(locked).load('mirror_one')).rejects.toThrow('EACCES')
    const absent = { read: async () => null, writeIfUnchanged: async () => true }
    await expect(createFileMirrorRecordStore(absent).load('mirror_one')).resolves.toEqual([])
  })
})

describe('tracker mirror conflicts in the shared inbox (READ-2)', () => {
  it('never rewrites an inbox it cannot parse', async () => {
    const files = new Map<string, string>([['.poutine/sync/conflict-inbox.json', 'not json']])
    const store: VaultTextFiles = {
      read: async (path) => files.get(path) ?? null,
      append: async () => undefined,
      writeIfUnchanged: async (path, text, expected) => {
        if ((files.get(path) ?? null) !== expected) return false
        files.set(path, text)
        return true
      },
    }
    const link = { id: 'mirror_one', tracker: 'mock', siteUrl: 'https://tracker.example' } as unknown as MirrorLink
    const conflict = buildMirrorClashConflict({ link, taskId: 'task_a', field: 'title', base: 'A', local: 'B', remote: 'C', detectedAt: new Date('2026-09-27T10:00:00.000Z') })
    await expect(createFileMirrorConflictInbox(store).record(conflict)).rejects.toThrow()
    expect(files.get('.poutine/sync/conflict-inbox.json')).toBe('not json')
  })

  describe.each([
    ['the poll state', '.poutine/tracker-mirror/state.json', (api: VaultTextFiles) => createFileMirrorStateStore(api).load()],
    ['the team map', '.poutine/tracker-mirror/link_1-teams.json', (api: VaultTextFiles) => createFileMirrorTeamMapStore(api).load('link_1')],
  ])('%s', (_name, path, load) => {
    it('absent is empty', async () => {
      expect(await load(memoryFiles().api)).toEqual({})
    })

    it("corrupt state throws and isn't overwritten", async () => {
      const { api, files, writes } = memoryFiles({ [path]: '{not json' })
      await expect(load(api)).rejects.toThrow()
      expect(files.get(path)).toBe('{not json')
      expect(writes).toEqual([])
    })

    it('an unreadable file rejects', async () => {
      const { api } = memoryFiles()
      await expect(load({ ...api, read: () => Promise.reject(new Error('EIO')) })).rejects.toThrow('EIO')
    })
  })
})
