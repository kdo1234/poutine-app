import { describe, expect, it } from 'vitest'
import { ensureDeviceIdentity, type DeviceIdentityPorts } from './deviceIdentity'

function fakePorts(initial: { settingsId?: string; lasting?: string | null; loadFails?: boolean; setUp?: boolean } = {}) {
  const state = { settingsId: initial.settingsId, lasting: initial.lasting ?? null, minted: 0, writes: [] as string[], problems: [] as string[], copyCalls: 0 }
  const ports: DeviceIdentityPorts = {
    readIdentity: () => (state.settingsId === undefined ? undefined : { deviceId: state.settingsId }),
    writeDeviceId: (id) => { state.settingsId = id; state.writes.push(id) },
    loadLastingId: async () => {
      state.copyCalls += 1
      if (initial.loadFails) throw new Error('helper missing')
      return state.lasting
    },
    saveLastingId: async (id) => {
      state.copyCalls += 1
      if (initial.loadFails) throw new Error('helper missing')
      state.lasting = id
    },
    newId: () => `minted-${++state.minted}`,
    syncSetUp: () => initial.setUp ?? true,
    reportCopyProblem: (action) => { state.problems.push(action) },
  }
  return { state, ports }
}

describe('ensureDeviceIdentity', () => {
  it('reads an existing id and copies it', async () => {
    const { state, ports } = fakePorts({ settingsId: 'device-a' })
    expect(await ensureDeviceIdentity(ports)).toBe('device-a')
    expect(state.lasting).toBe('device-a')
    expect(state.writes).toEqual([])
  })

  it('no settings id takes the lasting copy', async () => {
    const { state, ports } = fakePorts({ lasting: 'device-kept' })
    expect(await ensureDeviceIdentity(ports)).toBe('device-kept')
    expect(state.writes).toEqual(['device-kept'])
    expect(state.minted).toBe(0)
  })

  it('no copy mints once', async () => {
    const { state, ports } = fakePorts()
    expect(await ensureDeviceIdentity(ports)).toBe('minted-1')
    expect(state.lasting).toBe('minted-1')
    expect(state.writes).toEqual(['minted-1'])
  })

  it('a failing helper still mints', async () => {
    const { state, ports } = fakePorts({ loadFails: true })
    expect(await ensureDeviceIdentity(ports)).toBe('minted-1')
    expect(state.writes).toEqual(['minted-1'])
    expect(state.problems).toEqual(['load', 'save'])
  })

  it('two calls give one id', async () => {
    const { ports } = fakePorts()
    const first = await ensureDeviceIdentity(ports)
    expect(await ensureDeviceIdentity(ports)).toBe(first)
  })

  it.each([
    ['keeps the settings id', { settingsId: 'device-a', lasting: 'device-kept' }, 'device-a'],
    ['mints without reading the lasting copy', { lasting: 'device-kept' }, 'minted-1'],
  ])('a Mac that has not set up sync %s and never touches the Keychain copy', async (_label, initial, expected) => {
    const { state, ports } = fakePorts({ ...initial, setUp: false })
    expect(await ensureDeviceIdentity(ports)).toBe(expected)
    expect(state.copyCalls).toBe(0)
    expect(state.lasting).toBe('device-kept')
  })
})
