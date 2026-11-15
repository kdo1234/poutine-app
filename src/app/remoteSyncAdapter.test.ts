import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LanSyncCommand, LanSyncEvent } from './lanSyncBridge'

type Listener = (event: LanSyncEvent) => void
const listeners = new Set<Listener>()
let answer: (command: LanSyncCommand) => LanSyncEvent | null = () => null

vi.mock('./lanSyncAdapter', () => ({
  // The helper's reply goes out on the event stream before the command's IPC call resolves.
  lanSyncCommandBridge: () => async (command: LanSyncCommand) => {
    const reply = answer(command)
    if (reply) for (const listener of [...listeners]) listener(reply)
    return { ok: true, commandId: command.id }
  },
  subscribeLanSyncEvents: (listener: Listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}))

import { awaitRemoteSyncStatus, sendRemoteSyncCommand } from './remoteSyncAdapter'

describe('remote sync commands', () => {
  beforeEach(() => {
    listeners.clear()
    answer = () => null
  })

  it('a reply the helper sends before the command resolves still reaches its awaiter', async () => {
    answer = (command) => ({ kind: 'remote_sync_status', commandId: command.id, status: 'error', errorCode: 'not_configured', message: 'Remote Sync is unavailable: vault repo /v is not mounted in the helper.' })
    const sent = await sendRemoteSyncCommand({ command: 'remote_sync_verify', remoteUrl: 'https://example.com/a.git' })
    const reply = await awaitRemoteSyncStatus(sent.commandId ?? '', 50)
    expect(reply?.errorCode).toBe('not_configured')
    expect(listeners.size).toBe(0)
  })

  it('a reply that comes later is awaited as before, and only the command\'s own', async () => {
    const sent = await sendRemoteSyncCommand({ command: 'remote_sync_now' })
    const waiting = awaitRemoteSyncStatus(sent.commandId ?? '', 1_000)
    for (const listener of [...listeners]) listener({ kind: 'remote_sync_status', commandId: 'another', status: 'complete' })
    for (const listener of [...listeners]) listener({ kind: 'remote_sync_status', commandId: sent.commandId, status: 'complete', message: 'Pushed to the remote.' })
    expect((await waiting)?.message).toBe('Pushed to the remote.')
  })
})
