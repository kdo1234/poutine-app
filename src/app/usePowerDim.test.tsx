import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { IPadPowerDimEvent, IPadPowerDimSettings } from '../platform/powerDim'
import { powerDimWorkloadPolicy } from './powerDimWorkloadPolicy'
import { useInstallPowerDimRuntime, usePowerDimControl } from './usePowerDim'

const mocks = vi.hoisted(() => {
  let stateListener: ((event: IPadPowerDimEvent) => void) | undefined
  let settingsListener: ((event: IPadPowerDimSettings) => void) | undefined
  let requestListener: ((patch: Partial<IPadPowerDimSettings>) => void) | undefined
  return {
    getPowerDimState: vi.fn(),
    getPowerDimSettings: vi.fn(),
    notifyPowerDimInteraction: vi.fn(),
    notifyPowerDimSettingsWritten: vi.fn(),
    updateAppSettingsEntries: vi.fn(),
    onPowerDimSettingsChangeRequested: vi.fn((listener: (patch: Partial<IPadPowerDimSettings>) => void) => {
      requestListener = listener
      return vi.fn()
    }),
    onPowerDimStateChanged: vi.fn((listener: (event: IPadPowerDimEvent) => void) => {
      stateListener = listener
      return vi.fn()
    }),
    onPowerDimSettingsChanged: vi.fn((listener: (event: IPadPowerDimSettings) => void) => {
      settingsListener = listener
      return vi.fn()
    }),
    emitState(event: IPadPowerDimEvent) {
      stateListener?.(event)
    },
    emitSettings(event: IPadPowerDimSettings) {
      settingsListener?.(event)
    },
    emitRequest(patch: Partial<IPadPowerDimSettings>) {
      requestListener?.(patch)
    },
    resetListeners() {
      requestListener = undefined
      stateListener = undefined
      settingsListener = undefined
    },
  }
})

vi.mock('../platform/powerDim', async () => {
  const actual = await vi.importActual<typeof import('../platform/powerDim')>('../platform/powerDim')
  return {
    ...actual,
    getPowerDimState: mocks.getPowerDimState,
    getPowerDimSettings: mocks.getPowerDimSettings,
    notifyPowerDimInteraction: mocks.notifyPowerDimInteraction,
    notifyPowerDimSettingsWritten: mocks.notifyPowerDimSettingsWritten,
    onPowerDimSettingsChangeRequested: mocks.onPowerDimSettingsChangeRequested,
    onPowerDimStateChanged: mocks.onPowerDimStateChanged,
    onPowerDimSettingsChanged: mocks.onPowerDimSettingsChanged,
  }
})

vi.mock('../services/appSettingsPatch', () => ({ updateAppSettingsEntries: mocks.updateAppSettingsEntries }))

const activeEvent: IPadPowerDimEvent = {
  state: 'active',
  lowPowerMode: false,
  dimAfterMs: 30000,
  suppressionReasons: [],
  brightnessManaged: false,
  availability: { available: true },
}

const unavailableEvent: IPadPowerDimEvent = {
  ...activeEvent,
  availability: { available: false, reason: 'multi-scene' },
}

const bridgeFallbackEvent: IPadPowerDimEvent = {
  ...activeEvent,
  availability: { available: false, reason: 'not-ipad' },
}

const dimmedEvent: IPadPowerDimEvent = {
  state: 'dimmed',
  lowPowerMode: false,
  dimAfterMs: 30000,
  suppressionReasons: [],
  brightnessManaged: true,
  availability: { available: true },
}

describe('usePowerDim', () => {
  beforeEach(() => {
    mocks.resetListeners()
    mocks.getPowerDimState.mockReset()
    mocks.getPowerDimSettings.mockReset()
    mocks.notifyPowerDimInteraction.mockReset()
    mocks.notifyPowerDimSettingsWritten.mockReset()
    mocks.updateAppSettingsEntries.mockReset()
    mocks.onPowerDimStateChanged.mockClear()
    mocks.onPowerDimSettingsChanged.mockClear()
    mocks.getPowerDimState.mockResolvedValue(activeEvent)
    mocks.getPowerDimSettings.mockResolvedValue({ enabled: false, pauseWhileDrawingOrRecording: true })
    powerDimWorkloadPolicy.setEvent(activeEvent)
  })

  it('routes native dimmed events into the workload policy through the installed runtime', async () => {
    const listener = vi.fn()
    const unsubscribe = powerDimWorkloadPolicy.subscribe(listener)
    renderHook(() => useInstallPowerDimRuntime(true))
    await waitFor(() => expect(mocks.onPowerDimStateChanged).toHaveBeenCalled())

    act(() => {
      mocks.emitState(dimmedEvent)
    })

    expect(powerDimWorkloadPolicy.getSnapshot()).toBe('dimmed')
    expect(powerDimWorkloadPolicy.getEvent()).toEqual(dimmedEvent)
    expect(listener).toHaveBeenCalled()
    unsubscribe()
  })

  it('saves a change a native surface requests through the settings writer, then tells native', async () => {
    const written = { enabled: true, pauseWhileDrawingOrRecording: true }
    mocks.notifyPowerDimSettingsWritten.mockResolvedValue(written)
    renderHook(() => useInstallPowerDimRuntime(true))
    await waitFor(() => expect(mocks.onPowerDimSettingsChangeRequested).toHaveBeenCalled())

    act(() => {
      mocks.emitRequest({ enabled: true })
    })

    await waitFor(() => expect(mocks.notifyPowerDimSettingsWritten).toHaveBeenCalledTimes(1))
    expect(mocks.updateAppSettingsEntries).toHaveBeenCalledWith('ipadPowerDim', { set: { enabled: true } })
  })

  it('updates control state and workload state from native events', async () => {
    const { result } = renderHook(() => usePowerDimControl(true))
    await waitFor(() => expect(result.current.event).toEqual(activeEvent))

    act(() => {
      mocks.emitState(dimmedEvent)
      mocks.emitSettings({ enabled: true, pauseWhileDrawingOrRecording: false })
    })

    expect(result.current.event).toEqual(dimmedEvent)
    expect(result.current.settings).toEqual({ enabled: true, pauseWhileDrawingOrRecording: false })
    expect(result.current.workloadState).toBe('dimmed')
  })

  it('retries initial state hydration when the native bridge first reports unavailable', async () => {
    mocks.getPowerDimState.mockResolvedValueOnce(unavailableEvent).mockResolvedValue(activeEvent)

    const { result } = renderHook(() => usePowerDimControl(true))

    await waitFor(() => expect(result.current.event).toEqual(unavailableEvent))
    await waitFor(() => expect(result.current.event).toEqual(activeEvent), { timeout: 1000 })

    expect(mocks.getPowerDimState).toHaveBeenCalledTimes(2)
  })

  it('keeps the visible iPad control usable while retrying a bridge fallback state', async () => {
    mocks.getPowerDimState.mockResolvedValueOnce(bridgeFallbackEvent).mockResolvedValue(activeEvent)

    const { result } = renderHook(() => usePowerDimControl(true))

    await waitFor(() => expect(result.current.event.availability.available).toBe(true))
    expect(result.current.event.availability.reason).toBeUndefined()
    await waitFor(() => expect(mocks.getPowerDimState).toHaveBeenCalledTimes(2), { timeout: 1000 })
    expect(result.current.event).toEqual(activeEvent)
  })
})
