// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { created, askForMediaAccess, crashHandlers } = vi.hoisted(() => ({
  created: [] as Array<{ options: Record<string, unknown>; url: string; floating: unknown[]; handlers: Record<string, () => void> }>,
  askForMediaAccess: vi.fn(async () => true),
  crashHandlers: vi.fn(),
}))

class FakeBrowserWindow {
  options: Record<string, unknown>
  webContents = { id: 41 }
  record = { options: {}, url: '', floating: [] as unknown[], handlers: {} as Record<string, () => void> }
  constructor(options: Record<string, unknown>) {
    this.options = options
    this.record.options = options
    created.push(this.record)
  }
  setAlwaysOnTop(...args: unknown[]) { this.record.floating = args }
  once(event: string, listener: () => void) { this.record.handlers[event] = listener }
  loadURL(url: string) { this.record.url = url; return Promise.resolve() }
  isDestroyed() { return false }
  focus() {}
  setBounds() {}
  close() {}
  show() {}
}
const fakeElectron = {
  BrowserWindow: FakeBrowserWindow,
  screen: {
    getDisplayMatching: () => ({ workArea: { x: 1920, y: 0, width: 1440, height: 900 } }),
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
  },
  systemPreferences: { askForMediaAccess },
} as never

vi.mock('./windowCrashHandlers', () => ({ attachWindowCrashHandlers: crashHandlers }))

import { electronCaptureWindowDeps } from './captureWindowHost'

function deps() {
  return electronCaptureWindowDeps({
    electron: fakeElectron,
    entryUrl: () => 'app://poutine/index.html',
    preloadPath: '/app/preload.cjs',
    isPackaged: true,
    crashHandlers: () => ({ log: vi.fn(), report: vi.fn(), entryUrl: () => 'unused' }),
    guardNavigation: vi.fn(),
    openCameraSettings: async () => undefined,
    backgroundColor: () => '#fff',
    windowFor: () => ({ isDestroyed: () => false, getBounds: () => ({ x: 2000, y: 10, width: 800, height: 600 }) }) as never,
    webContentsById: () => ({}) as never,
  })
}

describe('electronCaptureWindowDeps', () => {
  beforeEach(() => { created.length = 0; crashHandlers.mockClear() })

  it('takes the work area of the display the requesting window is on', () => {
    expect(deps().workAreaFor(1)).toEqual({ x: 1920, y: 0, width: 1440, height: 900 })
  })

  it('asks macOS for the camera', async () => {
    await expect(deps().askCameraAccess()).resolves.toBe(true)
    expect(askForMediaAccess).toHaveBeenCalledWith('camera')
  })

  it('builds a floating, always-on-top, non-fullscreen "Camera" window on the capture page', () => {
    const handle = deps().createWindow({ x: 3000, y: 0, width: 380, height: 900 }, { mode: 'document', side: 'right' })
    const [window] = created
    expect(window?.options).toMatchObject({ title: 'Camera', x: 3000, width: 380, height: 900, alwaysOnTop: true, fullscreenable: false })
    expect(window?.floating).toEqual([true, 'floating'])
    expect(window?.url).toBe('app://poutine/index.html#capture-window?mode=document&side=right')
    expect(handle.webContentsId).toBe(41)
    expect(crashHandlers).toHaveBeenCalledTimes(1)
  })
})
