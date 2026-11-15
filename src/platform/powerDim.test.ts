// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const PoutinePowerDimMock = {
    getState: vi.fn(),
    userDidInteract: vi.fn(),
    acquireSuppression: vi.fn(),
    releaseSuppression: vi.fn(),
    getSettings: vi.fn(),
    settingsWritten: vi.fn(),
    addListener: vi.fn(),
  }
  const isNativePlatform = vi.fn(() => true)
  return { isNativePlatform, PoutinePowerDimMock }
})

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: mocks.isNativePlatform,
  },
  registerPlugin: vi.fn((name: string) => {
    if (name === 'PoutinePowerDim') return mocks.PoutinePowerDimMock
    return {}
  }),
}))

import {
  acquirePowerDimSuppression,
  defaultPowerDimSettings,
  getPowerDimSettings,
  getPowerDimState,
  notifyPowerDimInteraction,
  onPowerDimSettingsChanged,
  onPowerDimStateChanged,
  releasePowerDimSuppression,
  notifyPowerDimSettingsWritten,
  unavailablePowerDimState,
} from './powerDim'

describe('power dim bridge adapter', () => {
  beforeEach(() => {
    mocks.isNativePlatform.mockReset()
    mocks.isNativePlatform.mockReturnValue(true)
    vi.stubGlobal('Capacitor', { isNativePlatform: mocks.isNativePlatform })
    mocks.PoutinePowerDimMock.getState.mockReset()
    mocks.PoutinePowerDimMock.getSettings.mockReset()
    mocks.PoutinePowerDimMock.settingsWritten.mockReset()
    mocks.PoutinePowerDimMock.userDidInteract.mockReset()
    mocks.PoutinePowerDimMock.acquireSuppression.mockReset()
    mocks.PoutinePowerDimMock.releaseSuppression.mockReset()
    mocks.PoutinePowerDimMock.addListener.mockReset()
  })

  it('returns native state on native platforms', async () => {
    const state = {
      state: 'active' as const,
      lowPowerMode: false,
      dimAfterMs: 30000,
      suppressionReasons: [],
      brightnessManaged: false,
      availability: { available: true },
    }
    mocks.PoutinePowerDimMock.getState.mockResolvedValue(state)

    await expect(getPowerDimState()).resolves.toEqual(state)
  })

  it('falls back to unavailable state outside native platforms', async () => {
    mocks.isNativePlatform.mockReturnValue(false)

    await expect(getPowerDimState()).resolves.toEqual(unavailablePowerDimState)
    expect(mocks.PoutinePowerDimMock.getState).not.toHaveBeenCalled()
  })

  it('reads settings and reports a saved change through the power dim plugin', async () => {
    mocks.PoutinePowerDimMock.getSettings.mockResolvedValue({ enabled: true, pauseWhileDrawingOrRecording: false })
    mocks.PoutinePowerDimMock.settingsWritten.mockResolvedValue({ enabled: false, pauseWhileDrawingOrRecording: false })

    await expect(getPowerDimSettings()).resolves.toEqual({ enabled: true, pauseWhileDrawingOrRecording: false })
    await expect(notifyPowerDimSettingsWritten()).resolves.toEqual({ enabled: false, pauseWhileDrawingOrRecording: false })

    expect(mocks.PoutinePowerDimMock.settingsWritten).toHaveBeenCalledTimes(1)
  })

  it('uses default settings when native settings are unavailable', async () => {
    mocks.isNativePlatform.mockReturnValue(false)

    await expect(getPowerDimSettings()).resolves.toEqual(defaultPowerDimSettings)
  })

  it('treats empty suppression tokens from native as no-op leases', async () => {
    mocks.PoutinePowerDimMock.acquireSuppression.mockResolvedValue({ token: '' })

    await expect(acquirePowerDimSuppression('recording', 'transcription')).resolves.toBeNull()
    await releasePowerDimSuppression(null)

    expect(mocks.PoutinePowerDimMock.acquireSuppression).toHaveBeenCalledWith({ reason: 'recording', owner: 'transcription' })
    expect(mocks.PoutinePowerDimMock.releaseSuppression).not.toHaveBeenCalled()
  })

  it('notifies native about user interactions only on native platforms', async () => {
    mocks.PoutinePowerDimMock.userDidInteract.mockResolvedValue({})

    await notifyPowerDimInteraction()
    expect(mocks.PoutinePowerDimMock.userDidInteract).toHaveBeenCalledTimes(1)

    mocks.isNativePlatform.mockReturnValue(false)
    await notifyPowerDimInteraction()
    expect(mocks.PoutinePowerDimMock.userDidInteract).toHaveBeenCalledTimes(1)
  })

  it('returns and releases non-empty suppression leases', async () => {
    mocks.PoutinePowerDimMock.acquireSuppression.mockResolvedValue({ token: 'lease-1' })
    mocks.PoutinePowerDimMock.releaseSuppression.mockResolvedValue({})

    await expect(acquirePowerDimSuppression('drawing', 'paper-editor')).resolves.toBe('lease-1')
    await releasePowerDimSuppression('lease-1')

    expect(mocks.PoutinePowerDimMock.acquireSuppression).toHaveBeenCalledWith({ reason: 'drawing', owner: 'paper-editor' })
    expect(mocks.PoutinePowerDimMock.releaseSuppression).toHaveBeenCalledWith({ token: 'lease-1' })
  })

  it('ignores suppression leases outside native platforms', async () => {
    mocks.isNativePlatform.mockReturnValue(false)

    await expect(acquirePowerDimSuppression('drawing', 'paper-editor')).resolves.toBeNull()
    await releasePowerDimSuppression('lease-1')

    expect(mocks.PoutinePowerDimMock.acquireSuppression).not.toHaveBeenCalled()
    expect(mocks.PoutinePowerDimMock.releaseSuppression).not.toHaveBeenCalled()
  })

  it('subscribes to state changes without returning the Capacitor proxy', async () => {
    const remove = vi.fn()
    const state = {
      state: 'dimmed' as const,
      lowPowerMode: true,
      dimAfterMs: 10000,
      suppressionReasons: ['recording'],
      brightnessManaged: true,
      availability: { available: true },
    }
    let listener: ((event: typeof state) => void) | undefined
    mocks.PoutinePowerDimMock.addListener.mockImplementation(async (eventName: string, callback: typeof listener) => {
      expect(eventName).toBe('stateChanged')
      listener = callback
      return { remove }
    })
    const received = vi.fn()

    const unsubscribe = onPowerDimStateChanged(received)
    await vi.waitFor(() => expect(listener).toBeTypeOf('function'))
    listener?.(state)
    unsubscribe()

    expect(received).toHaveBeenCalledWith(state)
    expect(remove).toHaveBeenCalled()
  })

  it('subscribes to settings changes without returning the Capacitor proxy', async () => {
    const remove = vi.fn()
    let listener: ((event: { enabled: boolean; pauseWhileDrawingOrRecording: boolean }) => void) | undefined
    mocks.PoutinePowerDimMock.addListener.mockImplementation(async (eventName: string, callback: typeof listener) => {
      expect(eventName).toBe('settingsChanged')
      listener = callback
      return { remove }
    })
    const received = vi.fn()

    const unsubscribe = onPowerDimSettingsChanged(received)
    await vi.waitFor(() => expect(listener).toBeTypeOf('function'))
    listener?.({ enabled: true, pauseWhileDrawingOrRecording: true })
    unsubscribe()

    expect(received).toHaveBeenCalledWith({ enabled: true, pauseWhileDrawingOrRecording: true })
    expect(remove).toHaveBeenCalled()
  })
})
