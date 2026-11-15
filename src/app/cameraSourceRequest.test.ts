import { describe, expect, it, vi } from 'vitest'
import { registerCameraSourceHandler, requestCameraSource } from './cameraSourceRequest'

describe('camera source request', () => {
  it('runs the newest mounted host with the mode, and reports false with none', () => {
    expect(requestCameraSource('photo')).toBe(false)
    const older = vi.fn()
    const newer = vi.fn()
    const offOlder = registerCameraSourceHandler(older)
    const offNewer = registerCameraSourceHandler(newer)
    expect(requestCameraSource('document')).toBe(true)
    expect(newer).toHaveBeenCalledWith('document')
    expect(older).not.toHaveBeenCalled()
    offNewer()
    requestCameraSource('photo')
    expect(older).toHaveBeenCalledWith('photo')
    offOlder()
    expect(requestCameraSource('photo')).toBe(false)
  })
})
