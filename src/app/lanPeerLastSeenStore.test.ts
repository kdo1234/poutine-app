// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildUnifiedSyncDeviceRows, filterUnifiedSyncDeviceRows, deviceFilterIsApplicable, connectedDeviceIdsFromEvents, groupSyncConflictsByObject, humanizeConflictField, formatConflictValue } from './syncPanelModels'
import { at } from '../test/at';

describe('conflict display helpers (A5)', () => {
  it('humanizes field keys', () => {
    expect(humanizeConflictField('dueDate')).toBe('Due Date')
    expect(humanizeConflictField('due_date')).toBe('Due Date')
    expect(humanizeConflictField('')).toBe('Whole object')
  })
  it('formats values: strips quotes, dates, booleans', () => {
    expect(formatConflictValue('"hello"')).toBe('hello')
    expect(formatConflictValue('true')).toBe('Yes')
    expect(formatConflictValue('false')).toBe('No')
    expect(formatConflictValue('')).toBe('Empty')
    expect(formatConflictValue('"2026-06-15"')).toMatch(/2026/)
  })
})

describe('groupSyncConflictsByObject newer/newest (A2)', () => {
  const entry = (field: string, localAt: string, remoteAt: string) => ({
    id: `d:task/a.toml#${field}`, objectPath: 'task/a.toml', objectType: 'tasks', device: 'iPad',
    autoMergedFields: [], pendingFields: [field],
    fieldChanges: [{ field, localValue: 'l', remoteValue: 'r', localUpdatedAt: localAt, remoteUpdatedAt: remoteAt }],
    lifecycle: 'temporary', detectedAt: '2026-06-15T00:00:00.000Z',
  }) as never
  it('flags the newer side per field and the newest side per object', () => {
    const group = at(groupSyncConflictsByObject([
      entry('title', '2026-06-15T10:00:00Z', '2026-06-15T09:00:00Z'), // local newer
      entry('status', '2026-06-15T08:00:00Z', '2026-06-15T11:00:00Z'), // remote newer
    ]), 0)
    expect(group.fields.find((f) => f.field === 'title')?.newer).toBe('local')
    expect(group.fields.find((f) => f.field === 'status')?.newer).toBe('remote')
    expect(group.newestSide).toBe('remote') // max updatedAt overall is remote 11:00
  })
})

describe('groupSyncConflictsByObject', () => {
  const entry = (id: string, objectPath: string, device: string, field: string) => ({
    id, objectPath, objectType: 'tasks', device,
    autoMergedFields: [], pendingFields: [field],
    fieldChanges: [{ field, localValue: `L:${field}`, remoteValue: `R:${field}` }],
    lifecycle: 'temporary', detectedAt: '2026-06-15T00:00:00.000Z',
  }) as never

  it('collapses per-field entries of the same object into one group', () => {
    const groups = groupSyncConflictsByObject([
      entry('d:task/a.toml#title', 'task/a.toml', 'iPad', 'title'),
      entry('d:task/a.toml#status', 'task/a.toml', 'iPad', 'status'),
      entry('d:note/b.toml#body', 'note/b.toml', 'iPad', 'body'),
    ])
    expect(groups).toHaveLength(2)
    const a = groups.find((g) => g.objectPath === 'task/a.toml')!
    expect(a.fields.map((f) => f.field).sort()).toEqual(['status', 'title'])
    expect(a.fields.map((f) => f.entryId)).toContain('d:task/a.toml#title')
    expect(at(a.fields, 0).localValue?.startsWith('L:')).toBe(true)
  })

  it('keeps the same object from different devices as separate groups', () => {
    const groups = groupSyncConflictsByObject([
      entry('ipad:task/a.toml#title', 'task/a.toml', 'iPad', 'title'),
      entry('iphone:task/a.toml#title', 'task/a.toml', 'iPhone', 'title'),
    ])
    expect(groups).toHaveLength(2)
  })

  it('does not collide device/path across a delimiter ("home pad"+"x" vs "home"+"pad x")', () => {
    // A plain-space join would key both of these the same and merge two distinct objects.
    const groups = groupSyncConflictsByObject([
      entry('a', 'note/x', 'home pad', 'title'),
      entry('b', 'pad note/x', 'home', 'title'),
    ])
    expect(groups).toHaveLength(2)
  })
})

const pairedDevice = (id: string) => ({ id, name: id, keyId: 'k', publicKey: 'p' }) as never

describe('connectedDeviceIdsFromEvents (D1: driven by manager connect/disconnect)', () => {
  const ev = (kind: string, id: string, order: number) =>
    ({ kind, device: { id, name: id }, receivedAt: `2026-06-14T10:00:0${order}.000Z`, receivedOrder: order }) as never
  // Within the freshness TTL of the order-1..3 fixtures (the heartbeat re-asserts well inside it).
  const NOW = Date.parse('2026-06-14T10:00:05.000Z')

  it('stays connected after a recent connect event (heartbeat keeps it fresh)', () => {
    const connected = connectedDeviceIdsFromEvents([ev('sync_peer_connected', 'peer-1', 1)], NOW)
    expect([...connected]).toEqual(['peer-1'])
  })

  it('ages out a stale connect when no disconnect/heartbeat arrives', () => {
    // A missed disconnect must not leave a peer "Connected" forever: past the TTL it drops.
    const connected = connectedDeviceIdsFromEvents(
      [ev('sync_peer_connected', 'peer-1', 1)],
      Date.parse('2026-06-14T10:05:00.000Z'),
    )
    expect(connected.has('peer-1')).toBe(false)
  })

  it('clears immediately on disconnect (no waiting on a window)', () => {
    const connected = connectedDeviceIdsFromEvents([
      ev('sync_peer_connected', 'peer-1', 1),
      ev('sync_peer_disconnected', 'peer-1', 2),
    ], NOW)
    expect(connected.has('peer-1')).toBe(false)
  })

  it('reconnect after a disconnect is connected again', () => {
    const connected = connectedDeviceIdsFromEvents([
      ev('sync_peer_connected', 'peer-1', 1),
      ev('sync_peer_disconnected', 'peer-1', 2),
      ev('sync_peer_connected', 'peer-1', 3),
    ], NOW)
    expect([...connected]).toEqual(['peer-1'])
  })
})

describe('unified device rows: sort + filters', () => {
  it('sorts rows alphabetically by device id', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [pairedDevice('C'), pairedDevice('A'), pairedDevice('B')],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [],
    })
    expect(rows.map((r) => r.id)).toEqual(['A', 'B', 'C'])
  })

  it('reports a filter applicable only with >1 device and both values present', () => {
    const mixed = buildUnifiedSyncDeviceRows({
      pairedDevices: [pairedDevice('A')],
      discoveredDevices: [{ id: 'B', name: 'B' } as never],
      reachableDeviceIds: new Set(['B']),
      connectedDeviceIds: new Set(['B']),
      events: [],
    })
    // A: paired+not-reachable+not-connected; B: not-paired+reachable+connected.
    expect(deviceFilterIsApplicable(mixed, 'paired')).toBe(true)
    expect(deviceFilterIsApplicable(mixed, 'reachable')).toBe(true)
    expect(deviceFilterIsApplicable(mixed, 'connected')).toBe(true)

    const single = mixed.slice(0, 1)
    expect(deviceFilterIsApplicable(single, 'paired')).toBe(false) // only one device

    const allPaired = buildUnifiedSyncDeviceRows({
      pairedDevices: [pairedDevice('A'), pairedDevice('B')],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [],
    })
    expect(deviceFilterIsApplicable(allPaired, 'paired')).toBe(false) // all same value
  })

  it('filters by connected and ignores a stale toggle when not applicable', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [pairedDevice('A'), pairedDevice('B')],
      discoveredDevices: [],
      reachableDeviceIds: new Set(['A', 'B']),
      connectedDeviceIds: new Set(['A']),
      events: [],
    })
    expect(filterUnifiedSyncDeviceRows(rows, { connected: true }).map((r) => r.id)).toEqual(['A'])
    // 'reachable' is not applicable (both reachable) → toggle ignored, all shown.
    expect(filterUnifiedSyncDeviceRows(rows, { reachable: true }).map((r) => r.id)).toEqual(['A', 'B'])
  })
})

const subscribers: Array<(event: TimestampedSyncEvent) => void> = []
const readAppSettings = vi.fn()
const writeAppSettings = vi.fn().mockResolvedValue({ ok: true })

vi.mock('./lanSyncAdapter', () => ({
  subscribeLanSyncEvents: (cb: (event: TimestampedSyncEvent) => void) => {
    subscribers.push(cb)
    return () => {
      const i = subscribers.indexOf(cb)
      if (i >= 0) subscribers.splice(i, 1)
    }
  },
  lanDeviceIdentityStore: () => ({ readAppSettings, writeAppSettings }),
}))

function emit(event: Partial<TimestampedSyncEvent>) {
  for (const cb of [...subscribers]) cb(event as TimestampedSyncEvent)
}

describe('buildUnifiedSyncDeviceRows persisted last-seen fallback', () => {
  it('shows the persisted time for a paired peer with no live event', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'iPad', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [],
      persistedLastSeen: { 'peer-1': '2026-06-14T07:08:09.123Z' },
    })
    const row = rows.find((r) => r.id === 'peer-1')
    expect(row?.lastSeen).not.toBe('Never')
    expect(row?.reachable).toBe(false) // persisted value never implies reachable
  })

  it('prefers a live event over the persisted value', () => {
    const live: TimestampedSyncEvent = {
      kind: 'device_found',
      device: { id: 'peer-1', name: 'iPad' },
      receivedAt: '2026-06-14T20:00:00.000Z',
      receivedOrder: 1,
    } as TimestampedSyncEvent
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'iPad', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [live],
      persistedLastSeen: { 'peer-1': '2000-01-01T00:00:00.000Z' },
    })
    const row = rows.find((r) => r.id === 'peer-1')
    // 20:00 UTC → live event wins; not the year-2000 persisted stamp.
    expect(row?.lastSeen).not.toBe('Never')
  })

  it('upgrades a paired row name to the live advertised name when the stored name is just the id', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'peer-1', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [{ id: 'peer-1', name: 'Alex’s iPad' } as never],
      reachableDeviceIds: new Set(['peer-1']),
      events: [],
    })
    expect(rows.find((r) => r.id === 'peer-1')?.name).toBe('Alex’s iPad')
  })

  it('keeps a real stored name even if discovery only advertises the id', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'My iPad', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [{ id: 'peer-1', name: 'peer-1' } as never],
      reachableDeviceIds: new Set(['peer-1']),
      events: [],
    })
    expect(rows.find((r) => r.id === 'peer-1')?.name).toBe('My iPad')
  })

  it('sets per-device lastSync from the persisted last-run map (not the event log)', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'iPad', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [],
      lastSyncByDevice: { 'peer-1': '2026-06-14T20:00:00.000Z' },
    })
    expect(rows.find((r) => r.id === 'peer-1')?.lastSync).not.toBe('')
  })

  it('renders a days-old lastSync as a relative label, not a bare clock time', () => {
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'iPad', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [],
      lastSyncByDevice: { 'peer-1': threeDaysAgo },
    })
    const label = rows.find((r) => r.id === 'peer-1')?.lastSync ?? ''
    // "3d ago" style, never an "HH:MM:SS … AM/PM" clock that hides the date.
    expect(label).toMatch(/ago$/)
    expect(label).not.toMatch(/AM|PM/)
  })

  it('lastSync is empty when the device has never synced', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'iPad', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [],
      lastSyncByDevice: {},
    })
    expect(rows.find((r) => r.id === 'peer-1')?.lastSync).toBe('')
  })

  it('falls back to Never when neither a live event nor a persisted value exists', () => {
    const rows = buildUnifiedSyncDeviceRows({
      pairedDevices: [{ id: 'peer-1', name: 'iPad', keyId: 'k', publicKey: 'p' } as never],
      discoveredDevices: [],
      reachableDeviceIds: new Set(),
      events: [],
    })
    expect(rows.find((r) => r.id === 'peer-1')?.lastSeen).toBe('Never')
  })
})

describe('lanPeerLastSeenStore', () => {
  afterEach(async () => {
    const mod = await import('./lanPeerLastSeenStore')
    mod.__resetLanPeerLastSeenStoreForTests()
    subscribers.length = 0
    readAppSettings.mockReset()
    writeAppSettings.mockClear()
    vi.useRealTimers()
  })

  it('records presence events and seeds persisted values on start', async () => {
    readAppSettings.mockResolvedValue({ lanPeerLastSeen: { 'peer-old': '2025-01-01T00:00:00.000Z' } })
    const mod = await import('./lanPeerLastSeenStore')
    mod.startLanPeerLastSeenStore()
    // Let loadPersisted resolve.
    await Promise.resolve()
    await Promise.resolve()
    expect(mod.getLanPeerLastSeenSnapshot()['peer-old']).toBe('2025-01-01T00:00:00.000Z')

    emit({ kind: 'device_found', device: { id: 'peer-new', name: 'New' }, receivedAt: '2026-06-14T10:00:00.000Z' })
    expect(mod.getLanPeerLastSeenSnapshot()['peer-new']).toBe('2026-06-14T10:00:00.000Z')
  })

  it('ignores non-presence and failed-sync events', async () => {
    readAppSettings.mockResolvedValue({})
    const mod = await import('./lanPeerLastSeenStore')
    mod.startLanPeerLastSeenStore()
    emit({ kind: 'error', device: { id: 'peer-1', name: 'P1' }, receivedAt: '2026-06-14T10:00:00.000Z' })
    emit({ kind: 'sync_complete', status: 'error', device: { id: 'peer-1', name: 'P1' }, receivedAt: '2026-06-14T10:00:00.000Z' })
    expect(mod.getLanPeerLastSeenSnapshot()['peer-1']).toBeUndefined()
  })

  it('keeps the newest timestamp for a peer', async () => {
    readAppSettings.mockResolvedValue({})
    const mod = await import('./lanPeerLastSeenStore')
    mod.startLanPeerLastSeenStore()
    emit({ kind: 'device_found', device: { id: 'peer-1', name: 'P1' }, receivedAt: '2026-06-14T10:00:00.000Z' })
    emit({ kind: 'device_found', device: { id: 'peer-1', name: 'P1' }, receivedAt: '2026-06-14T09:00:00.000Z' })
    expect(mod.getLanPeerLastSeenSnapshot()['peer-1']).toBe('2026-06-14T10:00:00.000Z')
  })
})
