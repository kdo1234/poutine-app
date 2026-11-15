// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { dockedCaptureBounds, registerCaptureWindowIpc, type CaptureWindowDeps, type CaptureWindowHandle } from './captureWindow'

const page = { bytes: new Uint8Array([1, 2]), width: 2, height: 1, mimeType: 'image/jpeg' as const }

describe('dockedCaptureBounds', () => {
  it('sits flush to the right edge at the full work-area height', () => {
    expect(dockedCaptureBounds({ x: 0, y: 25, width: 1920, height: 1055 }, 'right')).toEqual({ x: 1540, y: 25, width: 380, height: 1055 })
  })
  it('sits flush to the left edge', () => {
    expect(dockedCaptureBounds({ x: 0, y: 25, width: 1920, height: 1055 }, 'left')).toEqual({ x: 0, y: 25, width: 380, height: 1055 })
  })
  it('follows a second display that sits left of or above the first (negative origin)', () => {
    const second = { x: -2560, y: -300, width: 2560, height: 1340 }
    expect(dockedCaptureBounds(second, 'left')).toEqual({ x: -2560, y: -300, width: 380, height: 1340 })
    expect(dockedCaptureBounds(second, 'right', 400)).toEqual({ x: -400, y: -300, width: 400, height: 1340 })
  })
  it('never exceeds a narrow work area', () => {
    expect(dockedCaptureBounds({ x: 10, y: 0, width: 300, height: 600 }, 'right').width).toBe(300)
  })
})

type Handler = (event: { sender: { id: number } }, ...args: never[]) => unknown
function setup(options: { camera?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  let closedListener: () => void = () => undefined
  const win = {
    webContentsId: 77,
    destroyed: false,
    isDestroyed() { return this.destroyed },
    focus: vi.fn(),
    setBounds: vi.fn(),
    close: vi.fn(function (this: { destroyed: boolean }) { this.destroyed = true; closedListener() }),
    onClosed(listener: () => void) { closedListener = listener },
  }
  const deps: CaptureWindowDeps = {
    workAreaFor: vi.fn(() => ({ x: 0, y: 0, width: 1920, height: 1000 })),
    askCameraAccess: vi.fn(async () => options.camera ?? true),
    openCameraSettings: vi.fn(async () => undefined),
    createWindow: vi.fn(() => win as unknown as CaptureWindowHandle),
  }
  registerCaptureWindowIpc({ handle: (channel: string, listener: Handler) => { handlers.set(channel, listener) } } as never, deps)
  const call = (channel: string, senderId: number, ...args: unknown[]) => (handlers.get(channel) as (e: unknown, ...a: unknown[]) => unknown)({ sender: { id: senderId } }, ...args)
  return { deps, win, call }
}
const request = { mode: 'photo', purpose: 'source' }
const afterTurn = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('capture window IPC', () => {
  it('opens docked on the requester display and resolves with the pages the window finishes with', async () => {
    const { deps, win, call } = setup()
    const result = call('capture:pages', 1, request) as Promise<unknown>
    await afterTurn()
    expect(deps.workAreaFor).toHaveBeenCalledWith(1)
    expect(deps.createWindow).toHaveBeenCalledWith({ x: 1540, y: 0, width: 380, height: 1000 }, { mode: 'photo', side: 'right' })
    await call('capture:finish', 77, [page, page])
    await expect(result).resolves.toEqual({ pages: [page, page] })
    expect(win.close).toHaveBeenCalledTimes(1)
  })

  it('a second request focuses the open window and rejects busy', async () => {
    const { win, call } = setup()
    void call('capture:pages', 1, request)
    await afterTurn()
    await expect(call('capture:pages', 2, request)).rejects.toMatchObject({ code: 'busy' })
    expect(win.focus).toHaveBeenCalled()
  })

  it('closing the window or cancelling resolves cancelled, and a new window may then open', async () => {
    const { deps, win, call } = setup()
    const first = call('capture:pages', 1, request) as Promise<unknown>
    await afterTurn()
    win.close()
    await expect(first).resolves.toEqual({ cancelled: true })
    win.destroyed = false
    const second = call('capture:pages', 1, request) as Promise<unknown>
    await afterTurn()
    await call('capture:cancel', 77)
    await expect(second).resolves.toEqual({ cancelled: true })
    expect(deps.createWindow).toHaveBeenCalledTimes(2)
  })

  it('a denied camera rejects camera-denied after sending the user to System Settings', async () => {
    const { deps, call } = setup({ camera: false })
    await expect(call('capture:pages', 1, request)).rejects.toMatchObject({ code: 'camera-denied' })
    expect(deps.openCameraSettings).toHaveBeenCalledTimes(1)
    expect(deps.createWindow).not.toHaveBeenCalled()
  })

  it('docks to the other side and remembers it for the next window', async () => {
    const { deps, win, call } = setup()
    void call('capture:pages', 1, request)
    await afterTurn()
    await call('capture:dock', 77, 'left')
    expect(win.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 380, height: 1000 })
    await call('capture:cancel', 77)
    win.destroyed = false
    void call('capture:pages', 1, request)
    await afterTurn()
    expect(deps.createWindow).toHaveBeenLastCalledWith(expect.objectContaining({ x: 0 }), { mode: 'photo', side: 'left' })
  })

  it('opens on the side the requesting window sends, not the one main last remembered (no re-dock flicker)', async () => {
    const { deps, call } = setup()
    void call('capture:pages', 1, { ...request, dockSide: 'left' })
    await afterTurn()
    expect(deps.createWindow).toHaveBeenLastCalledWith(expect.objectContaining({ x: 0 }), { mode: 'photo', side: 'left' })
  })

  it.each([['capture:finish', [page]], ['capture:cancel'], ['capture:dock', 'left']] as const)('%s is refused from any webContents but the capture window (SEC-1)', async (channel, ...args) => {
    const { call } = setup()
    void call('capture:pages', 1, request)
    await afterTurn()
    expect(() => call(channel, 1, ...args)).toThrow(expect.objectContaining({ code: 'forbidden' }))
    expect(() => call(channel, 99, ...args)).toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  it('refuses the window channels when no capture window is open', () => {
    const { call } = setup()
    expect(() => call('capture:cancel', 77)).toThrow(expect.objectContaining({ code: 'forbidden' }))
  })
})
