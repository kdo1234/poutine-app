// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { inMemoryAppSettingsWriters } from '../test/fakeAppSettings'
import { pendingSavesSettled, startScheduledSaves } from './pendingSaves'

const fake = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  emit: undefined as undefined | ((event: Record<string, unknown>) => void),
  logged: [] as unknown[][],
  store: undefined as undefined | { readAppSettings: () => Promise<Record<string, unknown>>; writeAppSettingsEntries: ReturnType<typeof vi.fn> },
}))

vi.mock('./lanSyncAdapter', () => ({
  subscribeLanSyncEvents: (listener: (event: Record<string, unknown>) => void) => {
    fake.emit = listener
    return () => undefined
  },
  lanDeviceIdentityStore: () => {
    fake.store ??= {
      readAppSettings: async () => structuredClone(fake.settings),
      ...inMemoryAppSettingsWriters(() => fake.settings, (next) => { fake.settings = next }),
    }
    return fake.store
  },
}))
vi.mock('../services/logger', () => ({
  logRuntimeError: (...args: unknown[]) => { fake.logged.push(args) },
}))

describe('LAN peer last-seen persistence (R14)', () => {
  it('logs a failed write as an error and sends the same entries again on the next flush', async () => {
    const store = await import('./lanPeerLastSeenStore')
    const writes = (await import('./lanSyncAdapter')).lanDeviceIdentityStore().writeAppSettingsEntries as ReturnType<typeof vi.fn>
    writes.mockRejectedValueOnce(new Error('disk full'))
    store.startLanPeerLastSeenStore()
    fake.emit?.({ kind: 'device_found', device: { id: 'peer-1' }, receivedAt: '2026-10-01T00:00:00.000Z' })

    startScheduledSaves()
    await pendingSavesSettled()
    expect(fake.logged.map((args) => args[0])).toEqual(['lan_peer_last_seen.persist_failed'])
    expect(fake.settings.lanPeerLastSeen).toBeUndefined()

    fake.emit?.({ kind: 'device_found', device: { id: 'peer-2' }, receivedAt: '2026-10-01T00:00:01.000Z' })
    startScheduledSaves()
    await pendingSavesSettled()
    expect(fake.settings.lanPeerLastSeen).toEqual({ 'peer-1': '2026-10-01T00:00:00.000Z', 'peer-2': '2026-10-01T00:00:01.000Z' })
  })
})
