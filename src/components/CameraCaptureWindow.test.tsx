import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapturedPage } from '../domain/ocrTypes'
import type { CaptureEngine } from '../services/captureFrame'
import { CameraCaptureWindow, type CaptureWindowPlatform } from './CameraCaptureWindow'

const size = 64 * 48
const detail = (shift = 0) => Uint8Array.from({ length: size }, (_, i) => ((i * 7 + shift * 97) % 200))

function setup(options: { frames?: () => Uint8Array; correct?: boolean; side?: 'left' | 'right' } = {}) {
  let taken = 0
  const encode = vi.fn(async (): Promise<CapturedPage> => ({ bytes: new Uint8Array([++taken]), width: 4000, height: 3000, mimeType: 'image/jpeg' }))
  const engine: CaptureEngine = {
    encode,
    sample: () => (options.frames ?? (() => detail()))(),
    imageSize: async () => ({ width: 800, height: 1000 }),
  }
  const track = { stop: vi.fn() }
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }) as unknown as MediaStream)
  const mediaDevices = {
    enumerateDevices: vi.fn(async () => [
      { kind: 'videoinput', deviceId: 'a', label: 'FaceTime HD' },
      { kind: 'videoinput', deviceId: 'b', label: 'iPhone Camera' },
      { kind: 'audioinput', deviceId: 'm', label: 'Mic' },
    ] as MediaDeviceInfo[]),
  }
  const platform: CaptureWindowPlatform = {
    finishCapture: vi.fn(async () => ({ ok: true })),
    cancelCapture: vi.fn(async () => ({ ok: true })),
    dockCaptureWindow: vi.fn(async () => ({ ok: true })),
    ...(options.correct ? { correctDocumentImage: vi.fn(async () => new Uint8Array([9, 9])) } : {}),
  }
  let clock = 0
  render(<CameraCaptureWindow params={{ mode: 'photo', side: options.side ?? 'right' }} platform={platform} openCamera={getUserMedia} mediaDevices={mediaDevices} engine={engine} now={() => clock} sampleIntervalMs={100} />)
  return { engine, encode, getUserMedia, platform, track, advance: (ms: number) => { clock += ms }, mediaDevices }
}

describe('CameraCaptureWindow', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    })
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, writable: true, value: null })
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('asks for 4K video, lists the video inputs only and does not mirror the preview', async () => {
    const { getUserMedia } = setup()
    await waitFor(() => expect(screen.getByRole('option', { name: 'iPhone Camera' })).toBeTruthy())
    expect(getUserMedia).toHaveBeenCalledWith({ width: { ideal: 3840 }, height: { ideal: 2160 } })
    expect(screen.queryByRole('option', { name: 'Mic' })).toBeNull()
    expect(screen.getByLabelText('Camera preview').getAttribute('style')).toBeNull()
  })

  it('remembers the chosen camera on this device and asks for it next time', async () => {
    setup()
    await waitFor(() => expect(screen.getByRole('option', { name: 'iPhone Camera' })).toBeTruthy())
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Camera' }), 'b')
    expect(localStorage.getItem('poutine.capture.cameraId.v1')).toBe('b')
    cleanup()
    const { getUserMedia } = setup()
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ deviceId: { ideal: 'b' } })))
  })

  it('shutter -> review -> Add page -> shutter -> Done returns both pages', async () => {
    const { platform, encode } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Take photo' }))
    expect(await screen.findByRole('region', { name: 'Review pages' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Add page' }))
    await userEvent.click(screen.getByRole('button', { name: 'Take photo' }))
    await screen.findByRole('list', { name: '2 pages taken' })
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(encode).toHaveBeenCalledTimes(2)
    const pages = vi.mocked(platform.finishCapture).mock.calls[0]?.[0] ?? []
    expect(pages.map((page) => [...page.bytes])).toEqual([[1], [2]])
  })

  it('Retake drops the page just taken', async () => {
    const { platform } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Take photo' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Retake' }))
    await userEvent.click(screen.getByRole('button', { name: 'Take photo' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }))
    expect(vi.mocked(platform.finishCapture).mock.calls[0]?.[0]).toHaveLength(1)
  })

  it('Space captures, and Escape cancels', async () => {
    const { encode, platform } = setup()
    fireEvent.keyDown(document.body, { key: ' ' })
    await screen.findByRole('region', { name: 'Review pages' })
    expect(encode).toHaveBeenCalledTimes(1)
    cleanup()
    const second = setup()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(second.platform.cancelCapture).toHaveBeenCalledTimes(1)
    expect(platform.cancelCapture).not.toHaveBeenCalled()
  })

  it('auto-capture fires once the page has been still for a second, and not before', async () => {
    vi.useFakeTimers()
    const { encode, advance } = setup()
    const stepClock = async (ms: number) => { for (let spent = 0; spent < ms; spent += 100) { advance(100); await act(async () => { await vi.advanceTimersByTimeAsync(100) }) } }
    await stepClock(100)
    await stepClock(500)
    expect(encode).not.toHaveBeenCalled()
    await stepClock(300)
    expect(screen.getByRole('progressbar', { name: 'Auto-capture countdown' })).toBeTruthy()
    await stepClock(300)
    expect(encode).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('region', { name: 'Review pages' })).toBeTruthy()
  })

  it('auto-capture off never fires, and the choice is remembered', async () => {
    vi.useFakeTimers()
    const { encode, advance } = setup()
    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-capture' })) })
    expect(localStorage.getItem('poutine.capture.autoCapture.v1')).toBe('false')
    for (let i = 0; i < 30; i += 1) { advance(100); await act(async () => { await vi.advanceTimersByTimeAsync(100) }) }
    expect(encode).not.toHaveBeenCalled()
  })

  it('a blank wall never fires', async () => {
    vi.useFakeTimers()
    const { encode, advance } = setup({ frames: () => new Uint8Array(size).fill(100) })
    for (let i = 0; i < 40; i += 1) { advance(100); await act(async () => { await vi.advanceTimersByTimeAsync(100) }) }
    expect(encode).toHaveBeenCalledTimes(0)
  })

  it('document mode uses the platform corrector when present and keeps the photo when it is not', async () => {
    const withCorrector = setup({ correct: true })
    await userEvent.click(screen.getByRole('button', { name: 'Take photo' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }))
    expect(vi.mocked(withCorrector.platform.finishCapture).mock.calls[0]?.[0]).toEqual([{ bytes: new Uint8Array([9, 9]), width: 800, height: 1000, mimeType: 'image/jpeg' }])
    cleanup()
    const without = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Take photo' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }))
    expect(vi.mocked(without.platform.finishCapture).mock.calls[0]?.[0]?.[0]?.bytes).toEqual(new Uint8Array([1]))
  })

  it('the dock toggle re-docks through the platform and remembers the side', async () => {
    const { platform } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Dock left' }))
    expect(platform.dockCaptureWindow).toHaveBeenCalledWith('left')
    expect(localStorage.getItem('poutine.capture.dockSide.v1')).toBe('left')
    expect(screen.getByRole('button', { name: 'Dock right' })).toBeTruthy()
  })

  it('a camera that will not start says so', async () => {
    const platform: CaptureWindowPlatform = { finishCapture: vi.fn(), cancelCapture: vi.fn(), dockCaptureWindow: vi.fn() }
    render(<CameraCaptureWindow params={{ mode: 'photo', side: 'right' }} platform={platform} openCamera={vi.fn(async () => { throw new Error('denied') })} mediaDevices={{ enumerateDevices: vi.fn(async () => []) }} />)
    expect((await screen.findByRole('alert')).textContent).toContain('The camera could not start')
  })

  it('stops the camera when the window goes away', async () => {
    const { track, getUserMedia } = setup()
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled())
    await screen.findByRole('option', { name: 'iPhone Camera' })
    cleanup()
    expect(track.stop).toHaveBeenCalledTimes(1)
  })
})
