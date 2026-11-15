import { afterEach, describe, expect, it, vi } from 'vitest'
import { openCameraStream, openMicrophoneStream, requestWebNotificationPermission } from './permissionRequests'

const realMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')

function installGetUserMedia(getUserMedia: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(getUserMedia) } })
}

afterEach(() => {
  if (realMediaDevices) Object.defineProperty(navigator, 'mediaDevices', realMediaDevices)
  else Reflect.deleteProperty(navigator, 'mediaDevices')
  vi.unstubAllGlobals()
})

describe('the web permission request owner (Z13)', () => {
  it('opens the microphone with the given constraints', async () => {
    const stream = {} as MediaStream
    installGetUserMedia(async () => stream)
    await expect(openMicrophoneStream({ channelCount: 1 })).resolves.toBe(stream)
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: { channelCount: 1 } })
  })

  it.each(['NotAllowedError', 'SecurityError', 'PermissionDeniedError'])('names a microphone denied with %s', async (name) => {
    installGetUserMedia(async () => { throw Object.assign(new Error('Permission denied'), { name }) })
    await expect(openMicrophoneStream()).rejects.toMatchObject({
      code: 'permission-microphone',
      message: expect.stringMatching(/^Microphone access is off for Poutine\. .*System Settings › Privacy & Security › Microphone\.$/),
    })
  })

  it('passes any other microphone failure on unchanged', async () => {
    const busy = Object.assign(new Error('Device in use'), { name: 'NotReadableError' })
    installGetUserMedia(async () => { throw busy })
    await expect(openMicrophoneStream()).rejects.toBe(busy)
  })

  it('opens the camera with the given video constraints and no audio', async () => {
    const stream = {} as MediaStream
    installGetUserMedia(async () => stream)
    await expect(openCameraStream({ width: { ideal: 3840 } })).resolves.toBe(stream)
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ video: { width: { ideal: 3840 } }, audio: false })
  })

  it('names a camera denied, and passes any other camera failure on unchanged', async () => {
    installGetUserMedia(async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }) })
    await expect(openCameraStream({})).rejects.toMatchObject({ code: 'permission-camera' })
    const busy = Object.assign(new Error('Device in use'), { name: 'NotReadableError' })
    installGetUserMedia(async () => { throw busy })
    await expect(openCameraStream({})).rejects.toBe(busy)
  })

  it('asks for web notifications only while the user has not decided', async () => {
    const requestPermission = vi.fn(async () => 'denied' as NotificationPermission)
    vi.stubGlobal('Notification', { permission: 'default', requestPermission })
    await expect(requestWebNotificationPermission()).resolves.toBe(false)
    expect(requestPermission).toHaveBeenCalledOnce()
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission })
    await expect(requestWebNotificationPermission()).resolves.toBe(true)
    vi.stubGlobal('Notification', { permission: 'denied', requestPermission })
    await expect(requestWebNotificationPermission()).resolves.toBe(false)
    expect(requestPermission).toHaveBeenCalledOnce()
  })
})
