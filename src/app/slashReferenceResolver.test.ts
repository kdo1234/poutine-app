// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { makeSlashReferenceResolver } from './slashReferenceResolver'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { noteRecordFixture, projectRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { testReadModelReader } from '../test/readModelTestClient'
import { inboxProjectId } from '../domain/inboxProject'

async function readerOf(objects: Parameters<Awaited<ReturnType<typeof createSqliteIndex>>['indexWorkspaceDelta']>[0]['objects']) {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return testReadModelReader(index)
}

describe('makeSlashReferenceResolver: a slash command is a choosing moment (KIND-3)', () => {
  it('resolves the one object a reference names, by id or exact title, over the whole vault', async () => {
    const resolver = makeSlashReferenceResolver({
      readModel: await readerOf([
        taskRecordFixture({ id: 'task_launch', name: 'Launch checklist' }),
        noteRecordFixture({ id: 'note_launch', body: 'Launch notes\n\nDetails' }),
        projectRecordFixture({ id: 'project_zephyr', name: 'Zephyr Launch' }),
      ]),
      projectRecords: [],
    })

    expect(await resolver.resolveSlashReference('task', 'Launch checklist')).toBe('task_launch')
    expect(await resolver.resolveSlashReference('task', 'task_launch')).toBe('task_launch')
    expect(await resolver.resolveSlashReference('note', 'Launch notes')).toBe('note_launch')
    expect(await resolver.resolveSlashReference('project', 'zephyr launch')).toBe('project_zephyr')
    // A word the one object's title starts with names it (the bounded search finds exactly one).
    expect(await resolver.resolveSlashReference('project', 'zeph')).toBe('project_zephyr')
    expect(await resolver.resolveSlashReference('project', 'Inbox')).toBe(inboxProjectId)
    expect(await resolver.resolveSlashReference('chat', 'chat_260501_120000_0a0a')).toBe('chat_260501_120000_0a0a')
  })

  it('never takes a first search row: ambiguous or unmatched text names nothing', async () => {
    const resolver = makeSlashReferenceResolver({
      readModel: await readerOf([
        projectRecordFixture({ id: 'project_garden_a', name: 'Garden' }),
        projectRecordFixture({ id: 'project_garden_b', name: 'Garden' }),
        taskRecordFixture({ id: 'task_launch', name: 'Launch checklist' }),
        taskRecordFixture({ id: 'task_launch_party', name: 'Launch party' }),
      ]),
      projectRecords: [],
    })

    expect(await resolver.resolveSlashReference('project', 'Garden')).toBe('')
    expect(await resolver.resolveSlashReference('task', 'Launch')).toBe('')
    expect(await resolver.resolveSlashReferenceList('project', 'Garden, Nothing')).toEqual([])
  })

  it('resolves nothing when the read model is unavailable (no in-memory fallback)', async () => {
    const resolver = makeSlashReferenceResolver({
      readModel: null,
      projectRecords: [],
    })

    expect(await resolver.resolveSlashReference('task', 'task_launch')).toBe('')
  })
})
