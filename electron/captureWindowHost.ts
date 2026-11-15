/**
 * The Electron side of the capture window (electron/captureWindow.ts owns the rules): builds the
 * BrowserWindow that shows the capture renderer, answers the display lookup and asks macOS for the
 * camera. The renderer is the app's own page with the `#capture-window` hash (src/main.tsx).
 */
import type { BrowserWindow as BrowserWindowInstance, screen as electronScreen, systemPreferences as electronSystemPreferences, WebContents } from 'electron'
import { captureWindowHash } from '../src/platform/captureWindowHash'
import { appWindowWebPreferences } from './browserSessionPolicy'
import { attachWindowCrashHandlers } from './windowCrashHandlers'
import type { CaptureWindowDeps } from './captureWindow'

export type CaptureWindowHostOptions = {
  /** Electron's own objects, passed in so a test passes fakes. */
  electron: { BrowserWindow: typeof BrowserWindowInstance; screen: typeof electronScreen; systemPreferences: typeof electronSystemPreferences }
  /** The app renderer URL (the Vite dev server in dev, else the app:// entry), without a hash. */
  entryUrl: () => string
  preloadPath: string
  isPackaged: boolean
  /** The same crash handling every app window gets (log, reload once, recovery screen). */
  crashHandlers: (win: BrowserWindowInstance) => Parameters<typeof attachWindowCrashHandlers>[1]
  /** The same navigation guard every app window gets. */
  guardNavigation: (win: BrowserWindowInstance) => void
  openCameraSettings: () => Promise<unknown>
  backgroundColor: () => string
  /** The window whose webContents id asked, or null. */
  windowFor: (webContents: WebContents) => BrowserWindowInstance | null
  webContentsById: (id: number) => WebContents | undefined
}

export function electronCaptureWindowDeps(options: CaptureWindowHostOptions): CaptureWindowDeps {
  const { BrowserWindow, screen, systemPreferences } = options.electron
  return {
    workAreaFor(requesterId) {
      const contents = options.webContentsById(requesterId)
      const requester = contents ? options.windowFor(contents) : null
      const display = requester && !requester.isDestroyed() ? screen.getDisplayMatching(requester.getBounds()) : screen.getPrimaryDisplay()
      return display.workArea
    },
    askCameraAccess: () => systemPreferences.askForMediaAccess('camera'),
    openCameraSettings: options.openCameraSettings,
    createWindow(bounds, params) {
      const win = new BrowserWindow({
        ...bounds,
        title: 'Camera',
        show: false,
        fullscreenable: false,
        minimizable: false,
        maximizable: false,
        alwaysOnTop: true,
        backgroundColor: options.backgroundColor(),
        webPreferences: appWindowWebPreferences(options.preloadPath, { isPackaged: options.isPackaged }),
      })
      win.setAlwaysOnTop(true, 'floating')
      options.guardNavigation(win)
      // A reload after a crash goes back to the capture page, not the workspace.
      attachWindowCrashHandlers(win, { ...options.crashHandlers(win), entryUrl: () => `${options.entryUrl()}${captureWindowHash(params)}` })
      win.once('ready-to-show', () => win.show())
      void win.loadURL(`${options.entryUrl()}${captureWindowHash(params)}`)
      return {
        webContentsId: win.webContents.id,
        isDestroyed: () => win.isDestroyed(),
        focus: () => win.focus(),
        setBounds: (next) => win.setBounds(next),
        close: () => win.close(),
        onClosed: (listener) => { win.once('closed', listener) },
      }
    },
  }
}
