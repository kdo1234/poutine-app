import { describe, expect, it, vi } from 'vitest'
import { externalOpenTargetFor, installNavigationGuard, isAppFrameNavigationTarget, isAppOwnNavigationTarget, type AppOrigin } from './navigationGuard'

const devOrigin: AppOrigin = {
  devServerOrigin: 'http://localhost:5173',
  appOrigin: 'app://poutine',
}

const packagedOnlyOrigin: AppOrigin = {
  devServerOrigin: null,
  appOrigin: 'app://poutine',
}

describe('isAppOwnNavigationTarget', () => {
  it('allows the dev server origin', () => {
    expect(isAppOwnNavigationTarget('http://localhost:5173/', devOrigin)).toBe(true)
  })

  it('allows a deeper path/hash on the dev server origin (client-side routing)', () => {
    expect(isAppOwnNavigationTarget('http://localhost:5173/#/tasks?x=1', devOrigin)).toBe(true)
  })

  it('allows the built entry, app://poutine/index.html', () => {
    expect(isAppOwnNavigationTarget('app://poutine/index.html', devOrigin)).toBe(true)
    expect(isAppOwnNavigationTarget('app://poutine/index.html', packagedOnlyOrigin)).toBe(true)
    expect(isAppOwnNavigationTarget('app://poutine/', packagedOnlyOrigin)).toBe(true)
  })

  it('allows the built entry with a hash/query (client-side routing)', () => {
    expect(isAppOwnNavigationTarget('app://poutine/index.html#/notes?id=1', packagedOnlyOrigin)).toBe(true)
  })

  it('denies every file: url, including the old packaged entry, and other app:// pages or hosts', () => {
    for (const url of [
      'file:///Applications/Poutine.app/Contents/Resources/dist/index.html',
      'app://poutine/extra.html',
      'app://poutine/assets/main.js',
      'app://other/index.html',
    ]) {
      expect(isAppOwnNavigationTarget(url, packagedOnlyOrigin), url).toBe(false)
    }
  })

  it('denies an arbitrary https page', () => {
    expect(isAppOwnNavigationTarget('https://example.invalid/', devOrigin)).toBe(false)
    expect(isAppOwnNavigationTarget('https://example.invalid/', packagedOnlyOrigin)).toBe(false)
  })

  it('denies a poutine:// deep link', () => {
    expect(isAppOwnNavigationTarget('poutine://object/task_1', devOrigin)).toBe(false)
    expect(isAppOwnNavigationTarget('poutine://object/task_1', packagedOnlyOrigin)).toBe(false)
  })

  it('denies javascript: urls', () => {
    expect(isAppOwnNavigationTarget('javascript:alert(document.cookie)', devOrigin)).toBe(false)
  })

  it('denies data: urls', () => {
    expect(isAppOwnNavigationTarget('data:text/html,<script>alert(1)</script>', devOrigin)).toBe(false)
  })

  it('denies a file: url outside the app bundle', () => {
    expect(isAppOwnNavigationTarget('file:///etc/passwd', devOrigin)).toBe(false)
    expect(isAppOwnNavigationTarget('file:///Applications/Poutine.app/Contents/Resources/dist/other.html', devOrigin)).toBe(false)
  })

  it('denies unparseable input', () => {
    expect(isAppOwnNavigationTarget('not a url', devOrigin)).toBe(false)
    expect(isAppOwnNavigationTarget('', devOrigin)).toBe(false)
    expect(isAppOwnNavigationTarget(undefined, devOrigin)).toBe(false)
    expect(isAppOwnNavigationTarget(null, devOrigin)).toBe(false)
    expect(isAppOwnNavigationTarget(42, devOrigin)).toBe(false)
  })

  it('does not treat a malformed dev origin as a crash, and still checks the app origin', () => {
    const brokenDevOrigin: AppOrigin = { devServerOrigin: 'not a url', appOrigin: devOrigin.appOrigin }
    expect(isAppOwnNavigationTarget('app://poutine/index.html', brokenDevOrigin)).toBe(true)
    expect(isAppOwnNavigationTarget('https://example.invalid/', brokenDevOrigin)).toBe(false)
  })
})

describe('externalOpenTargetFor', () => {
  it('routes a validated https url to the system browser', () => {
    expect(externalOpenTargetFor('https://example.com/path')).toEqual({ via: 'system-browser', url: 'https://example.com/path' })
  })

  it('routes a validated http url to the system browser', () => {
    expect(externalOpenTargetFor('http://example.com/')).toEqual({ via: 'system-browser', url: 'http://example.com/' })
  })

  it('routes a poutine:// link to the app link handler', () => {
    expect(externalOpenTargetFor('poutine://object/task_1')).toEqual({ via: 'app-link', url: 'poutine://object/task_1' })
  })

  it('denies javascript: urls (no target)', () => {
    expect(externalOpenTargetFor('javascript:alert(1)')).toBeNull()
  })

  it('denies data: urls (no target)', () => {
    expect(externalOpenTargetFor('data:text/html,<script>alert(1)</script>')).toBeNull()
  })

  it('denies file: urls (no target)', () => {
    expect(externalOpenTargetFor('file:///etc/passwd')).toBeNull()
  })

  it('denies unparseable input (no target)', () => {
    expect(externalOpenTargetFor('not a url')).toBeNull()
    expect(externalOpenTargetFor(undefined)).toBeNull()
  })
})

type GuardFrame = { origin: string; parent: GuardFrame | null }
type FrameEvent = { url: string; isMainFrame: boolean; frame: GuardFrame | null; preventDefault(): void }

function fakeContents() {
  const listeners = new Map<string, (event: { preventDefault(): void }, url: string) => void>()
  let frameListener: ((event: FrameEvent) => void) | null = null
  let openHandler: ((details: { url: string }) => { action: 'deny' }) | null = null
  return {
    contents: {
      on: (event: string, listener: unknown) => {
        if (event === 'will-frame-navigate') frameListener = listener as (event: FrameEvent) => void
        else listeners.set(event, listener as (event: { preventDefault(): void }, url: string) => void)
      },
      setWindowOpenHandler: (handler: (details: { url: string }) => { action: 'deny' }) => {
        openHandler = handler
      },
      setWebRTCIPHandlingPolicy: vi.fn(),
    },
    fireWillNavigate(url: string) {
      const preventDefault = vi.fn()
      listeners.get('will-navigate')?.({ preventDefault }, url)
      return preventDefault
    },
    fireWillRedirect(url: string) {
      const preventDefault = vi.fn()
      listeners.get('will-redirect')?.({ preventDefault }, url)
      return preventDefault
    },
    fireWindowOpen(url: string) {
      return openHandler?.({ url })
    },
    fireFrameNavigate(url: string, isMainFrame = false, frame: FrameEvent['frame'] = null) {
      const preventDefault = vi.fn()
      frameListener?.({ url, isMainFrame, frame, preventDefault })
      return preventDefault
    },
  }
}

describe('isAppFrameNavigationTarget', () => {
  it('allows app-made blobs, the PDF viewer and blank frames, and denies other app files', () => {
    expect(isAppFrameNavigationTarget('app://poutine/extra.html', packagedOnlyOrigin)).toBe(false)
    expect(isAppFrameNavigationTarget('http://localhost:5173/extra.html', devOrigin)).toBe(false)
    expect(isAppFrameNavigationTarget('blob:app://poutine/6a1b2c3d-0000-4000-8000-000000000000', packagedOnlyOrigin)).toBe(true)
    expect(isAppFrameNavigationTarget('blob:http://localhost:5173/6a1b2c3d-0000-4000-8000-000000000000', devOrigin)).toBe(true)
    expect(isAppFrameNavigationTarget('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', packagedOnlyOrigin)).toBe(true)
    expect(isAppFrameNavigationTarget('about:blank', packagedOnlyOrigin)).toBe(true)
    expect(isAppFrameNavigationTarget('about:srcdoc', packagedOnlyOrigin)).toBe(true)
  })

  it('denies web pages, other app files, data:/javascript:, opaque-origin blobs and other extensions', () => {
    for (const url of [
      'https://example.invalid/',
      'http://localhost:5173/',
      'http://localhost:5173/index.html',
      'http://localhost:5174/extra.html',
      'file:///Applications/Poutine.app/Contents/Resources/dist/index.html',
      'file:///Applications/Poutine.app/Contents/Resources/dist/extra.html',
      'blob:file:///6a1b2c3d-0000-4000-8000-000000000000',
      'app://poutine/index.html',
      'app://other/extra.html',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'javascript:alert(1)',
      'blob:null/6a1b2c3d-0000-4000-8000-000000000000',
      'blob:https://example.invalid/6a1b2c3d',
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/index.html',
      'poutine://object/task_1',
      '',
      42,
    ]) {
      expect(isAppFrameNavigationTarget(url, devOrigin), String(url)).toBe(false)
    }
  })
})

describe('installNavigationGuard', () => {
  it('denies a subframe navigating to another app file, and leaves main-frame navigation to will-navigate', () => {
    const { contents, fireFrameNavigate } = fakeContents()
    installNavigationGuard(contents, packagedOnlyOrigin, { openExternal: vi.fn() })
    expect(fireFrameNavigate('https://example.invalid/exfil')).toHaveBeenCalledTimes(1)
    expect(fireFrameNavigate('app://poutine/extra.html')).toHaveBeenCalledTimes(1)
    expect(fireFrameNavigate('about:blank')).not.toHaveBeenCalled()
    expect(fireFrameNavigate('https://example.invalid/', true)).not.toHaveBeenCalled()
  })

  it('keeps WebRTC off non-proxied UDP in app windows (SEC-3 backstop)', () => {
    const { contents } = fakeContents()
    installNavigationGuard(contents, packagedOnlyOrigin, { openExternal: vi.fn() })
    expect(contents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp')
  })

  it('does not block in-window navigation to the app origin', () => {
    const { contents, fireWillNavigate } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal: vi.fn() })
    const preventDefault = fireWillNavigate('http://localhost:5173/')
    expect(preventDefault).not.toHaveBeenCalled()
  })

  it('blocks in-window navigation to a foreign origin', () => {
    const { contents, fireWillNavigate } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal: vi.fn() })
    const preventDefault = fireWillNavigate('https://example.invalid/')
    expect(preventDefault).toHaveBeenCalledOnce()
  })

  it('blocks will-redirect the same way', () => {
    const { contents, fireWillRedirect } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal: vi.fn() })
    const preventDefault = fireWillRedirect('https://example.invalid/')
    expect(preventDefault).toHaveBeenCalledOnce()
  })

  it('never lets setWindowOpenHandler create a new window', () => {
    const { contents, fireWindowOpen } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal: vi.fn() })
    expect(fireWindowOpen('https://example.com/')).toEqual({ action: 'deny' })
    expect(fireWindowOpen('poutine://object/task_1')).toEqual({ action: 'deny' })
    expect(fireWindowOpen('javascript:alert(1)')).toEqual({ action: 'deny' })
  })

  it('opens a validated http(s) window-open target in the system browser', () => {
    const openExternal = vi.fn()
    const { contents, fireWindowOpen } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal })
    fireWindowOpen('https://example.com/path')
    expect(openExternal).toHaveBeenCalledWith('https://example.com/path')
  })

  it('hands a poutine:// window-open target to the app link handler route too', () => {
    const openExternal = vi.fn()
    const { contents, fireWindowOpen } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal })
    fireWindowOpen('poutine://object/task_1')
    expect(openExternal).toHaveBeenCalledWith('poutine://object/task_1')
  })

  it('does not call openExternal for a denied window-open target', () => {
    const openExternal = vi.fn()
    const { contents, fireWindowOpen } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal })
    fireWindowOpen('javascript:alert(1)')
    fireWindowOpen('file:///etc/passwd')
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('does not throw when openExternal rejects or throws', () => {
    const { contents, fireWindowOpen } = fakeContents()
    installNavigationGuard(contents, devOrigin, { openExternal: () => { throw new Error('boom') } })
    expect(() => fireWindowOpen('https://example.com/')).not.toThrow()
  })
})
