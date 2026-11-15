import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCapturePreferences, saveCapturePreference } from './capturePreferences'

describe('capture preferences', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    })
  })

  it('defaults to auto-capture on, document mode on, docked right, no camera chosen', () => {
    expect(loadCapturePreferences()).toEqual({ cameraId: null, autoCapture: true, documentMode: true, dockSide: 'right' })
  })

  it('remembers each choice on this device', () => {
    saveCapturePreference('cameraId', 'cam-2')
    saveCapturePreference('autoCapture', false)
    saveCapturePreference('documentMode', false)
    saveCapturePreference('dockSide', 'left')
    expect(loadCapturePreferences()).toEqual({ cameraId: 'cam-2', autoCapture: false, documentMode: false, dockSide: 'left' })
    saveCapturePreference('cameraId', null)
    expect(loadCapturePreferences().cameraId).toBeNull()
  })
})
