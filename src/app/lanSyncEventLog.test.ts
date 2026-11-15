// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { inMemoryAppSettingsWriters } from '../test/fakeAppSettings'
import { pendingSavesSettled, startScheduledSaves } from './pendingSaves'

const fake = vi.hoisted((): { settings: Record<string, unknown> } => ({ settings: {} }))

const shared = vi.hoisted(() => ({ store: undefined as undefined | { readAppSettings: () => Promise<Record<string, unknown>>; writeAppSettingsEntries: ReturnType<typeof vi.fn> } }))
const logged = vi.hoisted(() => [] as unknown[][])
vi.mock('../services/logger', () => ({
  logRuntimeError: (...args: unknown[]) => { logged.push(args) },
}))

vi.mock('./lanSyncAdapter', () => ({
  subscribeLanSyncEvents: () => () => undefined,
  lanDeviceIdentityStore: () => {
    shared.store ??= {
      readAppSettings: async () => structuredClone(fake.settings),
      ...inMemoryAppSettingsWriters(() => fake.settings, (next) => { fake.settings = next }),
    }
    return shared.store
  },
}))

const otherWindowEvent = { kind: 'sync_complete', status: 'complete', message: 'from the other window', receivedAt: '2026-10-01T00:00:00.000Z' }

describe('LAN sync event log persistence (ST1)', () => {
  it('writes only its own entries, so another window\'s events survive, and a clear empties every window\'s', async () => {
    fake.settings = { lanSyncEvents: { other_1: otherWindowEvent } }
    const log = await import('./lanSyncEventLog')
    log.appendLanSyncEventToLog({ kind: 'sync_complete', status: 'complete', message: 'from this window' })
    await vi.waitFor(() => expect(log.getLanSyncEventLogSnapshot().map((event) => event.message)).toEqual(['from this window', 'from the other window']))
    // The other window logs one more event while this window's write is still waiting.
    fake.settings = { lanSyncEvents: { ...(fake.settings.lanSyncEvents as object), other_2: { ...otherWindowEvent, message: 'later, other window' } } }

    startScheduledSaves()
    await pendingSavesSettled()

    const stored = fake.settings.lanSyncEvents as Record<string, { message?: string }>
    expect(Object.values(stored).map((event) => event.message).sort()).toEqual(['from the other window', 'from this window', 'later, other window'])
    const [mine] = log.getLanSyncEventLogSnapshot()
    expect(stored[mine?.logId ?? '']?.message).toBe('from this window')

    log.clearLanSyncEventLog()
    await vi.waitFor(() => expect(fake.settings.lanSyncEvents).toEqual({}))
  })

  it('logs a device-level event every window received once, under its event id, live and after a restart', async () => {
    vi.resetModules()
    const deviceEvent = { kind: 'sync_complete' as const, status: 'complete', message: 'paired with iPad', eventId: 'evt_1' }
    // The other window already stored the same host event (one id for every window).
    fake.settings = { lanSyncEvents: { evt_1: { ...deviceEvent, receivedAt: '2026-10-01T00:00:00.000Z' } } }
    const log = await import('./lanSyncEventLog')
    const saves = await import('./pendingSaves')
    log.appendLanSyncEventToLog(deviceEvent)
    log.appendLanSyncEventToLog({ kind: 'sync_complete', status: 'complete', message: 'requested here' })
    await vi.waitFor(() => expect(log.getLanSyncEventLogSnapshot().map((event) => event.message)).toEqual(['requested here', 'paired with iPad']))
    saves.startScheduledSaves()
    await saves.pendingSavesSettled()
    const stored = fake.settings.lanSyncEvents as Record<string, { message?: string }>
    expect(Object.values(stored).map((event) => event.message).sort()).toEqual(['paired with iPad', 'requested here'])
    expect(stored.evt_1?.message).toBe('paired with iPad')
  })

  it('logs a failed write as an error and sends the same entries again on the next flush (R14)', async () => {
    fake.settings = {}
    logged.length = 0
    vi.resetModules()
    const log = await import('./lanSyncEventLog')
    const { pendingSavesSettled: settled, startScheduledSaves: flushNow } = await import('./pendingSaves')
    const writes = (await import('./lanSyncAdapter')).lanDeviceIdentityStore().writeAppSettingsEntries as ReturnType<typeof vi.fn>
    writes.mockRejectedValueOnce(new Error('disk full'))
    log.appendLanSyncEventToLog({ kind: 'sync_complete', status: 'complete', message: 'kept after a failed write' })
    flushNow()
    await settled()
    expect(logged.map((args) => args[0])).toEqual(['lan_sync_event_log.persist_failed'])

    log.appendLanSyncEventToLog({ kind: 'sync_complete', status: 'complete', message: 'second' })
    flushNow()
    await settled()
    const stored = fake.settings.lanSyncEvents as Record<string, { message?: string }>
    expect(Object.values(stored).map((event) => event.message).sort()).toEqual(['kept after a failed write', 'second'])
  })
})
