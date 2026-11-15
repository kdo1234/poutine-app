import { describe, expect, it, afterEach } from 'vitest'
import { parseQueuedWriteGrants, serializeQueuedWriteGrants, type QueuedWriteGrant } from '../domain/queuedWriteGrants'
import {
  forgetQueuedWriteGrant,
  loadQueuedWriteGrants,
  queuedWriteGrantsSettled,
  rememberQueuedWriteGrant,
  registerQueuedGrantIo,
  resetQueuedWriteGrantsForTests,
} from './queuedWriteGrantStore'

const due = Date.UTC(2026, 6, 6, 12, 0)

function grant(owner = 'agentrun_a', root = '/vaults/one'): QueuedWriteGrant {
  return {
    vaultRoot: root,
    owner,
    tool: 'delete_object',
    args: { id: 'task_1' },
    context: { label: 'Harbor' },
    origin: { source: 'routine', routineName: 'Morning briefing', runId: owner },
    dueAt: due,
    routineId: 'routine_1',
    routineName: 'Morning briefing',
    label: `Delete an object (${owner})`,
  }
}

afterEach(() => {
  resetQueuedWriteGrantsForTests()
})

describe('queued write grant store', () => {
  it('writes a grant after the file has loaded, and an absent file starts empty', async () => {
    const root = '/vaults/one'
    let text: string | null = null
    registerQueuedGrantIo(root, {
      read: async () => text,
      write: async (next) => { text = next },
    })
    await expect(loadQueuedWriteGrants(root)).resolves.toEqual([])
    await rememberQueuedWriteGrant(grant())
    await queuedWriteGrantsSettled(root)
    expect(parseQueuedWriteGrants(text ?? '')).toEqual([grant()])
  })

  it('keeps a grant remembered before the load and does not resurrect one forgotten before it', async () => {
    const root = '/vaults/race'
    const kept = grant('agentrun_keep', root)
    const dropped = grant('agentrun_drop', root)
    let text: string | null = serializeQueuedWriteGrants([kept, dropped])
    registerQueuedGrantIo(root, {
      read: async () => text,
      write: async (next) => { text = next },
    })
    await rememberQueuedWriteGrant({ ...kept, label: 'kept in memory' })
    await forgetQueuedWriteGrant(root, dropped.owner, dropped.tool, dropped.args)
    const loaded = await loadQueuedWriteGrants(root)
    await queuedWriteGrantsSettled(root)
    expect(loaded).toEqual([{ ...kept, label: 'kept in memory' }])
    expect(parseQueuedWriteGrants(text ?? '')).toEqual([{ ...kept, label: 'kept in memory' }])
  })

  it('does not overwrite a file that is unreadable or a different format', async () => {
    const wrong = '{"format":"other"}\n'
    let text: string | null = wrong
    const writes: string[] = []
    registerQueuedGrantIo('/vaults/bad', {
      read: async () => text,
      write: async (next) => { writes.push(next); text = next },
    })
    await loadQueuedWriteGrants('/vaults/bad')
    await rememberQueuedWriteGrant(grant('agentrun_a', '/vaults/bad'))
    await queuedWriteGrantsSettled('/vaults/bad')
    expect(writes).toEqual([])
    expect(text).toBe(wrong)

    let threw = 0
    registerQueuedGrantIo('/vaults/unreadable', {
      read: async () => { throw new Error('unreadable') },
      write: async () => { threw += 1 },
    })
    await expect(loadQueuedWriteGrants('/vaults/unreadable')).resolves.toEqual([])
    await rememberQueuedWriteGrant(grant('agentrun_a', '/vaults/unreadable'))
    await queuedWriteGrantsSettled('/vaults/unreadable')
    expect(threw).toBe(0)
  })

  it('does not return a grant remembered before this file was bound', async () => {
    const root = '/vaults/one'
    await rememberQueuedWriteGrant(grant('agentrun_other', root))
    let text: string | null = null
    registerQueuedGrantIo(root, {
      read: async () => text,
      write: async (next) => { text = next },
    })
    await expect(loadQueuedWriteGrants(root)).resolves.toEqual([])
    expect(text).toBeNull()
  })

  it('keeps two vaults\' grants apart', async () => {
    const files = new Map<string, string | null>([['/vaults/a', null], ['/vaults/b', null]])
    for (const root of ['/vaults/a', '/vaults/b']) {
      registerQueuedGrantIo(root, {
        read: async () => files.get(root) ?? null,
        write: async (next) => { files.set(root, next) },
      })
      await loadQueuedWriteGrants(root)
    }
    await rememberQueuedWriteGrant(grant('agentrun_a', '/vaults/a'))
    await rememberQueuedWriteGrant(grant('agentrun_b', '/vaults/b'))
    await queuedWriteGrantsSettled('/vaults/a')
    await queuedWriteGrantsSettled('/vaults/b')
    expect(parseQueuedWriteGrants(files.get('/vaults/a') ?? '')?.map((item) => item.owner)).toEqual(['agentrun_a'])
    expect(parseQueuedWriteGrants(files.get('/vaults/b') ?? '')?.map((item) => item.owner)).toEqual(['agentrun_b'])
  })
})
