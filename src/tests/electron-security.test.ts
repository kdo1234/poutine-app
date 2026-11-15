// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { registerSecretIpc, secretIpcChannels, withStoredRemoteSyncToken } from '../../electron/secretIpc'
import { createSecretDestinations } from '../../electron/secretDestinations'
import {
  appWindowWebPreferences,
  browserSessionPartition,
  browserViewWebPreferences,
  hardenCreatedWebContents,
  installAppSessionPolicy,
  installBrowserSessionPolicy,
  installBrowserWindowOpenPolicy,
  installFetchOnlySessionPolicy,
} from '../../electron/browserSessionPolicy'
import {
  assertSafeSecretKey,
  browserClipCorsOrigin,
  browserClipPaired,
  browserClipRejectionMessage,
  browserClipRequestRejection,
  isPoutineClipperOrigin,
  poutineClipperChromeExtensionId,
  maxBrowserClipImageBytes,
  pathIsInsideRoot,
  safeBrowserClipUrl,
  validateBrowserClipDataUrl,
} from '../../electron/security'
import { installNavigationGuard } from '../../electron/navigationGuard'
import { pushToMapList } from '../domain/mapList'

describe('Electron security helpers', () => {
  it('recognizes paths inside a trusted root without accepting sibling prefixes', () => {
    expect(pathIsInsideRoot('/vault', '/vault/task/task_1.toml')).toBe(true)
    expect(pathIsInsideRoot('/vault', '/vault')).toBe(true)
    expect(pathIsInsideRoot('/vault', '/vault2/task/task_1.toml')).toBe(false)
    expect(pathIsInsideRoot('/vault', '/vault/../secrets.txt')).toBe(false)
  })

  // R31 clip-server auth: only the Poutine Clipper's origin, never no origin, another extension or a page.
  it.each([
    [`chrome-extension://${poutineClipperChromeExtensionId}`, true],
    ['safari-web-extension://3f2a9c1e-7b4d-4e5f-9a8b-0c1d2e3f4a5b', true],
    ['chrome-extension://abcdefghijklmnopabcdefghijklmnop', false],
    ['moz-extension://0b9f7c1e-3a2d-4c5b-8e6f-123456789abc', false],
    ['https://example.com', false],
    ['null', false],
    [undefined, false],
  ])('the clip server answers origin %s: %s', (origin, allowed) => {
    expect(isPoutineClipperOrigin(origin)).toBe(allowed)
    expect(browserClipCorsOrigin(origin)).toBe(allowed ? origin : '')
    const request = { remoteAddress: '127.0.0.1', host: '127.0.0.1:48735', origin }
    if (allowed) expect(browserClipRequestRejection(request, 48735)).toBeNull()
    else expect(browserClipRequestRejection(request, 48735)).toBe('extension-only')
  })

  it('pairs a request only with the app\'s own pairing code', async () => {
    const code = async () => 'code_123456789012'
    expect(await browserClipPaired('code_123456789012', code)).toBe(true)
    expect(await browserClipPaired([' code_123456789012 '], code)).toBe(true)
    expect(await browserClipPaired('code_123456789013', code)).toBe(false)
    expect(await browserClipPaired('', async () => '')).toBe(false)
  })

  it('reads no secret for a request that presents no pairing code (KEYCHAIN-LAZY)', async () => {
    const read = vi.fn(async () => 'code_123456789012')
    expect(await browserClipPaired(undefined, read)).toBe(false)
    expect(await browserClipPaired('  ', read)).toBe(false)
    expect(await browserClipPaired([], read)).toBe(false)
    expect(read).not.toHaveBeenCalled()
  })

  it('allows only loopback sockets with this server\'s own Host header (no DNS rebinding)', () => {
    const ok = { remoteAddress: '127.0.0.1', host: '127.0.0.1:48735', origin: `chrome-extension://${poutineClipperChromeExtensionId}` }
    expect(browserClipRequestRejection(ok, 48735)).toBeNull()
    expect(browserClipRequestRejection({ ...ok, remoteAddress: '::ffff:127.0.0.1', host: 'localhost:48735' }, 48735)).toBeNull()
    expect(browserClipRequestRejection({ ...ok, remoteAddress: '192.168.1.20' }, 48735)).toBe('local-only')
    expect(browserClipRequestRejection({ ...ok, remoteAddress: undefined }, 48735)).toBe('local-only')
    expect(browserClipRequestRejection({ ...ok, host: 'rebind.attacker.example:48735', origin: undefined }, 48735)).toBe('bad-host')
    expect(browserClipRequestRejection({ ...ok, host: '127.0.0.1:1234' }, 48735)).toBe('bad-host')
    expect(browserClipRequestRejection({ ...ok, host: undefined }, 48735)).toBe('bad-host')
    expect(browserClipRequestRejection({ ...ok, origin: 'https://example.com' }, 48735)).toBe('extension-only')
    expect(browserClipRejectionMessage('local-only')).toBe('Only localhost connections are allowed.')
    expect(browserClipRejectionMessage('bad-host')).toBe('Host is not allowed.')
    expect(browserClipRejectionMessage('extension-only')).toBe('Only the Poutine Clipper extension may connect.')
  })

  it('rejects unsafe secure-storage keys', () => {
    expect(assertSafeSecretKey('openai_api_key')).toBe('openai_api_key')
    expect(() => assertSafeSecretKey('../openai_api_key')).toThrow('Invalid secure storage key')
  })

  it('keeps only http and https URLs from clipped pages', () => {
    expect(safeBrowserClipUrl('https://example.com/path')).toBe('https://example.com/path')
    expect(safeBrowserClipUrl('javascript:alert(1)')).toBe('')
    expect(safeBrowserClipUrl('file:secret.txt')).toBe('')
  })

  it('accepts only bounded image data URLs', () => {
    const valid = validateBrowserClipDataUrl(`data:image/webp;base64,${Buffer.from('image').toString('base64')}`)
    expect(valid?.mimeType).toBe('image/webp')
    expect(validateBrowserClipDataUrl(`data:text/html;base64,${Buffer.from('<script>').toString('base64')}`)).toBeNull()
    expect(validateBrowserClipDataUrl(`data:image/png;base64,${Buffer.from('image').toString('base64').replace('a', 'a\n')}`)?.bytes.length).toBe(5)
    expect(validateBrowserClipDataUrl(`data:image/png;base64,${Buffer.alloc(maxBrowserClipImageBytes + 1).toString('base64')}`)).toBeNull()
  })
})

type Listener = (...args: unknown[]) => void

function fakeBrowserSession() {
  const listeners = new Map<string, Listener[]>()
  const session = {
    permissionRequestHandler: null as null | ((...args: unknown[]) => void),
    permissionCheckHandler: null as null | ((...args: unknown[]) => boolean),
    devicePermissionHandler: null as null | ((...args: unknown[]) => boolean),
    setPermissionRequestHandler(handler: (...args: unknown[]) => void) { session.permissionRequestHandler = handler },
    setPermissionCheckHandler(handler: (...args: unknown[]) => boolean) { session.permissionCheckHandler = handler },
    setDevicePermissionHandler(handler: (...args: unknown[]) => boolean) { session.devicePermissionHandler = handler },
    on(event: string, listener: Listener) {
      pushToMapList(listeners, event, listener)
      return session
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
  }
  return session
}

function requestPermission(session: ReturnType<typeof fakeBrowserSession>, permission: string, details: Record<string, unknown> = {}) {
  return new Promise<boolean>((resolve) => {
    session.permissionRequestHandler?.({ id: 7 }, permission, resolve, { requestingUrl: 'https://site.example/page', ...details })
  })
}

const pageContents = { getURL: () => 'https://site.example/page' }

function fakeDownloadItem(filename: string) {
  const listeners = new Map<string, Listener>()
  const item = {
    savePath: '',
    cancelled: false,
    getFilename: () => filename,
    getURL: () => `https://site.example/${filename}`,
    dialogOptions: null as null | Record<string, unknown>,
    setSavePath: (path: string) => { item.savePath = path },
    setSaveDialogOptions: (options: Record<string, unknown>) => { item.dialogOptions = options },
    getSavePath: () => item.savePath,
    cancel: () => { item.cancelled = true },
    once: (event: string, listener: Listener) => { listeners.set(event, listener) },
    finish: (state: string) => listeners.get('done')?.({}, state),
  }
  return item
}

describe('App window session policy (W4)', () => {
  const appOrigin = { appOrigin: 'app://poutine', devServerOrigin: null }
  const installed = () => {
    const session = fakeBrowserSession()
    installAppSessionPolicy(session as never, () => appOrigin, () => 9)
    return session
  }

  it('lets only the app page record audio, use the camera, notify and use the clipboard', async () => {
    const session = installed()
    const fromApp = { requestingUrl: 'app://poutine/index.html', isMainFrame: true }
    await expect(requestPermission(session, 'media', { ...fromApp, mediaTypes: ['audio'] })).resolves.toBe(true)
    for (const permission of ['notifications', 'clipboard-read', 'clipboard-sanitized-write']) {
      await expect(requestPermission(session, permission, fromApp)).resolves.toBe(true)
    }
    expect(session.permissionCheckHandler?.(null, 'media', 'app://poutine', { mediaType: 'audio' })).toBe(true)
    const captureWindow = (details: Record<string, unknown>) => new Promise<boolean>((resolve) => session.permissionRequestHandler?.({ id: 9 }, 'media', resolve, details))
    await expect(captureWindow({ ...fromApp, mediaTypes: ['video'] })).resolves.toBe(true)
    await expect(captureWindow({ ...fromApp, mediaTypes: ['audio', 'video'] })).resolves.toBe(true)
    expect(session.permissionCheckHandler?.({ id: 9 }, 'media', 'app://poutine', { mediaType: 'video' })).toBe(true)
  })

  it('refuses the camera to an app window that is not the open capture window', async () => {
    const session = installed()
    const fromApp = { requestingUrl: 'app://poutine/index.html', isMainFrame: true }
    await expect(requestPermission(session, 'media', { ...fromApp, mediaTypes: ['video'] })).resolves.toBe(false)
    await expect(requestPermission(session, 'media', { ...fromApp, mediaTypes: ['audio', 'video'] })).resolves.toBe(false)
    expect(session.permissionCheckHandler?.({ id: 7 }, 'media', 'app://poutine', { mediaType: 'video' })).toBe(false)
    expect(session.permissionCheckHandler?.(null, 'media', 'app://poutine', { mediaType: 'video' })).toBe(false)
    await expect(requestPermission(session, 'media', { ...fromApp, mediaTypes: ['audio'] })).resolves.toBe(true)
  })

  it('refuses the camera from a subframe or another origin, screen capture, devices and every other permission, from any frame or origin', async () => {
    const session = installed()
    const fromApp = { requestingUrl: 'app://poutine/index.html', isMainFrame: true }
    await expect(requestPermission(session, 'media', { requestingUrl: fromApp.requestingUrl, isMainFrame: false, mediaTypes: ['video'] })).resolves.toBe(false)
    await expect(requestPermission(session, 'media', { requestingUrl: 'https://evil.example/', isMainFrame: true, mediaTypes: ['video'] })).resolves.toBe(false)
    await expect(requestPermission(session, 'media', { ...fromApp, mediaTypes: ['audio', 'screen'] })).resolves.toBe(false)
    await expect(requestPermission(session, 'media', { ...fromApp, mediaTypes: [] })).resolves.toBe(false)
    for (const permission of ['geolocation', 'display-capture', 'midi', 'midiSysex', 'hid', 'serial', 'usb', 'openExternal', 'fullscreen', 'pointerLock', 'unknown']) {
      await expect(requestPermission(session, permission, fromApp)).resolves.toBe(false)
    }
    await expect(requestPermission(session, 'notifications', { requestingUrl: 'app://poutine/index.html', isMainFrame: false })).resolves.toBe(false)
    await expect(requestPermission(session, 'media', { requestingUrl: 'https://evil.example/', isMainFrame: true, mediaTypes: ['audio'] })).resolves.toBe(false)
    expect(session.permissionCheckHandler?.(null, 'clipboard-read', 'https://evil.example', {})).toBe(false)
    expect(session.devicePermissionHandler?.({ deviceType: 'usb', origin: 'app://poutine' })).toBe(false)
  })
})

describe('Fetch-only session policy (W4: tracker relay, component downloads)', () => {
  it('grants no permission or device to any origin and cancels every download', async () => {
    const session = fakeBrowserSession()
    expect(installFetchOnlySessionPolicy(session as never)).toBe(session)
    for (const permission of ['media', 'notifications', 'clipboard-read', 'geolocation', 'usb', 'unknown']) {
      await expect(requestPermission(session, permission, { requestingUrl: 'app://poutine/index.html', isMainFrame: true, mediaTypes: ['audio'] })).resolves.toBe(false)
      expect(session.permissionCheckHandler?.(null, permission, 'app://poutine', { mediaType: 'audio' })).toBe(false)
    }
    expect(session.devicePermissionHandler?.({ deviceType: 'usb', origin: 'app://poutine' })).toBe(false)
    const item = fakeDownloadItem('payload.dmg')
    session.emit('will-download', {}, item, pageContents)
    expect(item.cancelled).toBe(true)
    expect(item.savePath).toBe('')
  })
})

describe('In-app browser session policy', () => {
  it('uses a dedicated persistent partition, never the app default session', () => {
    const prefs = browserViewWebPreferences()
    expect(browserSessionPartition).toBe('persist:browser')
    expect(prefs).toMatchObject({ partition: 'persist:browser', sandbox: true, contextIsolation: true, nodeIntegration: false })
    expect(prefs).not.toHaveProperty('preload')
  })

  it('denies permission requests by default', async () => {
    const session = fakeBrowserSession()
    const promptForMedia = vi.fn(async () => true)
    installBrowserSessionPolicy(session as never, { promptForMedia, downloadsDir: () => '/tmp/dl' })
    for (const permission of ['geolocation', 'notifications', 'midi', 'midiSysex', 'clipboard-read', 'display-capture', 'openExternal', 'fullscreen', 'pointerLock', 'unknown']) {
      await expect(requestPermission(session, permission)).resolves.toBe(false)
    }
    expect(promptForMedia).not.toHaveBeenCalled()
    expect(session.permissionCheckHandler?.(null, 'geolocation', 'https://site.example', {})).toBe(false)
    expect(session.permissionCheckHandler?.(null, 'media', 'https://site.example', { mediaType: 'video' })).toBe(false)
    expect(session.devicePermissionHandler?.({ deviceType: 'usb', origin: 'https://site.example' })).toBe(false)
  })

  it('prompts the user for camera and microphone and remembers the answer per origin', async () => {
    const session = fakeBrowserSession()
    const promptForMedia = vi.fn(async (request: { origin: string }) => request.origin === 'https://meet.example')
    installBrowserSessionPolicy(session as never, { promptForMedia, downloadsDir: () => '/tmp/dl' })

    await expect(requestPermission(session, 'media', { requestingUrl: 'https://meet.example/room', mediaTypes: ['audio', 'video'] })).resolves.toBe(true)
    expect(promptForMedia).toHaveBeenCalledWith(expect.objectContaining({ origin: 'https://meet.example', mediaTypes: ['audio', 'video'] }))
    expect(session.permissionCheckHandler?.(null, 'media', 'https://meet.example', { mediaType: 'audio' })).toBe(true)
    await expect(requestPermission(session, 'media', { requestingUrl: 'https://meet.example/other', mediaTypes: ['audio'] })).resolves.toBe(true)
    expect(promptForMedia).toHaveBeenCalledTimes(1)

    await expect(requestPermission(session, 'media', { requestingUrl: 'https://evil.example/', mediaTypes: ['video'] })).resolves.toBe(false)
    expect(session.permissionCheckHandler?.(null, 'media', 'https://evil.example', { mediaType: 'video' })).toBe(false)
    // Media requests without camera/mic types (or with an empty list) are denied without prompting.
    await expect(requestPermission(session, 'media', { requestingUrl: 'https://x.example/', mediaTypes: [] })).resolves.toBe(false)
    expect(promptForMedia).toHaveBeenCalledTimes(2)
  })

  it('saves downloads into the downloads folder without a dialog, under a safe unique name, quarantined before they are reported', async () => {
    const session = fakeBrowserSession()
    const onDownloadDone = vi.fn()
    const quarantine = vi.fn(async () => undefined)
    installBrowserSessionPolicy(session as never, {
      promptForMedia: async () => false,
      downloadsDir: () => '/Users/me/Downloads',
      pathExists: (path) => path === '/Users/me/Downloads/report.pdf',
      onDownloadDone,
      quarantine,
    })
    const item = fakeDownloadItem('report.pdf')
    session.emit('will-download', { preventDefault: vi.fn() }, item, pageContents)
    expect(item.savePath).toBe('/Users/me/Downloads/report (1).pdf')
    item.finish('completed')
    expect(quarantine).toHaveBeenCalledWith('/Users/me/Downloads/report (1).pdf')
    await vi.waitFor(() => expect(onDownloadDone).toHaveBeenCalledWith(expect.objectContaining({ state: 'completed', path: '/Users/me/Downloads/report (1).pdf' })))

    const traversal = fakeDownloadItem('../../Library/LaunchAgents/evil.plist')
    session.emit('will-download', { preventDefault: vi.fn() }, traversal, pageContents)
    expect(traversal.savePath).toBe('/Users/me/Downloads/evil.plist')
  })

  it('saves 3 downloads per site per 10 s without asking, then asks with the save panel (SC8)', () => {
    let now = 1_000_000
    const session = fakeBrowserSession()
    installBrowserSessionPolicy(session as never, { promptForMedia: async () => false, downloadsDir: () => '/dl', pathExists: () => false, now: () => now })
    const download = (name: string, page = pageContents) => {
      const item = fakeDownloadItem(name)
      session.emit('will-download', { preventDefault: vi.fn() }, item, page)
      return item
    }
    const burst = ['a.zip', 'b.zip', 'c.zip'].map((name) => download(name))
    expect(burst.map((item) => item.savePath)).toEqual(['/dl/a.zip', '/dl/b.zip', '/dl/c.zip'])
    const fourth = download('d.zip')
    expect(fourth.savePath).toBe('')
    expect(fourth.dialogOptions?.defaultPath).toBe('/dl/d.zip')
    expect(String(fourth.dialogOptions?.message)).toContain('https://site.example')
    // Another site has its own burst; the first site saves again once the window has passed.
    expect(download('e.zip', { getURL: () => 'https://other.example/' }).savePath).toBe('/dl/e.zip')
    now += 10_000
    expect(download('f.zip').savePath).toBe('/dl/f.zip')
  })

  it('opens window.open targets in the same view for http(s) and never creates a new window', () => {
    let windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null
    const contents = {
      setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) => { windowOpenHandler = handler },
      loadURL: vi.fn(async () => undefined),
    }
    const onNavigationBlocked = vi.fn()
    installBrowserWindowOpenPolicy(contents as never, { onNavigationBlocked })
    expect(windowOpenHandler!({ url: 'https://example.com/next' })).toEqual({ action: 'deny' })
    expect(contents.loadURL).toHaveBeenCalledWith('https://example.com/next')
    expect(windowOpenHandler!({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' })
    expect(windowOpenHandler!({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' })
    expect(contents.loadURL).toHaveBeenCalledTimes(1)
    expect(onNavigationBlocked).toHaveBeenCalledTimes(2)
  })

  it('refuses <webview> attachment in every web contents', () => {
    const appListeners = new Map<string, Listener>()
    const fakeApp = { on: (event: string, listener: Listener) => { appListeners.set(event, listener) } }
    hardenCreatedWebContents(fakeApp as never)
    const contentsListeners = new Map<string, Listener>()
    const contents = { on: (event: string, listener: Listener) => { contentsListeners.set(event, listener) } }
    appListeners.get('web-contents-created')?.({}, contents)
    const event = { preventDefault: vi.fn() }
    contentsListeners.get('will-attach-webview')?.(event, {}, {})
    expect(event.preventDefault).toHaveBeenCalled()
  })
})

function memorySecretStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    has: vi.fn(async (name: string) => values.has(name)),
    get: vi.fn(async (name: string) => values.get(name) ?? null),
    set: vi.fn(async (name: string, value: string) => { values.set(name, value) }),
    delete: vi.fn(async (name: string) => { values.delete(name) }),
    names: vi.fn(async (prefix: string) => [...values.keys()].filter((name) => name.startsWith(prefix))),
  }
}

function registeredSecretHandlers(store: ReturnType<typeof memorySecretStore>, deps: Partial<Parameters<typeof registerSecretIpc>[2]> = {}, confirm = vi.fn(async () => false)) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  registerSecretIpc({ handle: (channel, listener) => { handlers.set(channel, listener as never) } }, store, {
    destinations: createSecretDestinations({ store, confirm }),
    ...deps,
  })
  return handlers
}

describe('Secret IPC surface', () => {
  const secrets = {
    apiKey_anthropic: 'sk-ant-SECRET',
    apiKey_openai: 'sk-openai-SECRET',
    remoteSyncToken_vault_1: 'ghp_SECRET',
  }

  it('exposes no generic secret getter through preload or main', () => {
    const root = resolve(__dirname, '../..')
    const preload = readFileSync(resolve(root, 'electron/preload.ts'), 'utf8')
    const main = readFileSync(resolve(root, 'electron/main.ts'), 'utf8')
    expect(preload).not.toMatch(/['"]secure:/)
    expect(preload).not.toMatch(/secureGet/)
    expect(main).not.toMatch(/ipcMain\.handle\(['"]secure:/)
  })

  it('registers only named, purpose-scoped channels', () => {
    const handlers = registeredSecretHandlers(memorySecretStore())
    expect([...handlers.keys()].sort()).toEqual([...secretIpcChannels].sort())
    expect([...handlers.keys()].some((channel) => /(^|:)(get|read)/i.test(channel.split(':')[1] ?? ''))).toBe(false)
  })

  it('never returns stored secret values to the renderer', async () => {
    const store = memorySecretStore(secrets)
    const handlers = registeredSecretHandlers(store)
    const results = [
      await handlers.get('secrets:providerKeyStatus')?.({}),
      await handlers.get('secrets:remoteSyncTokenStatus')?.({}, 'vault_1'),
    ]
    expect(results[0]).toEqual({ anthropic: true, openai: true, azure: false, openaiCompatible: false })
    expect(results[1]).toEqual({ saved: true })
    expect(JSON.stringify(results)).not.toMatch(/SECRET/)
  })

  it('validates scoped writes and deletes', async () => {
    const store = memorySecretStore()
    const handlers = registeredSecretHandlers(store)
    await handlers.get('secrets:setProviderKey')?.({}, 'anthropic', '  sk-ant-new  ')
    expect(store.values.get('apiKey_anthropic')).toBe('sk-ant-new')
    await expect(handlers.get('secrets:setProviderKey')?.({}, 'ollama', 'x')).rejects.toThrow()
    await expect(handlers.get('secrets:setProviderKey')?.({}, 'anthropic', '   ')).rejects.toThrow()
    await expect(handlers.get('secrets:setRemoteSyncToken')?.({}, '../escape', 't')).rejects.toThrow()
    await handlers.get('secrets:deleteProviderKey')?.({}, 'anthropic')
    expect(store.values.has('apiKey_anthropic')).toBe(false)
  })

  it('fills a remote sync token reference from the store in main, only for its bound https remote', async () => {
    const store = memorySecretStore({ ...secrets, dest_remoteSyncToken_vault_1: JSON.stringify(['https://github.com/a/b']) })
    const destinations = createSecretDestinations({ store, confirm: vi.fn(async () => false) })
    await expect(withStoredRemoteSyncToken({ id: '1', command: 'set_remote_sync_config', remoteUrl: 'https://github.com/a/b', remoteTokenVaultKey: 'vault_1' }, store, destinations))
      .resolves.toEqual({ id: '1', command: 'set_remote_sync_config', remoteUrl: 'https://github.com/a/b', remoteToken: 'ghp_SECRET' })
    await expect(withStoredRemoteSyncToken({ id: '2', command: 'remote_sync_verify', remoteToken: 'typed', remoteTokenVaultKey: 'vault_1' }, store, destinations))
      .resolves.toEqual({ id: '2', command: 'remote_sync_verify', remoteToken: 'typed' })
    await expect(withStoredRemoteSyncToken({ id: '3', command: 'set_remote_sync_config', remoteUrl: 'https://github.com/a/b', remoteTokenVaultKey: 'missing' }, store, destinations))
      .resolves.toEqual({ id: '3', command: 'set_remote_sync_config', remoteUrl: 'https://github.com/a/b' })
    const plain: { id: string; command: string; remoteToken?: string } = { id: '4', command: 'sync' }
    await expect(withStoredRemoteSyncToken(plain, store, destinations)).resolves.toBe(plain)
    // Another remote, plain http, or no URL never gets the token (the user declined the prompt).
    for (const remoteUrl of ['https://evil.example/a/b', 'http://github.com/a/b', undefined]) {
      const filled = await withStoredRemoteSyncToken({ id: '5', command: 'set_remote_sync_config', remoteUrl, remoteTokenVaultKey: 'vault_1' }, store, destinations)
      expect(filled).not.toHaveProperty('remoteToken')
    }
  })
})

describe('main app window navigation guard', () => {
  it('is installed on every app BrowserWindow createWindow makes', () => {
    const main = readFileSync(resolve(__dirname, '../../electron/main.ts'), 'utf8')
    const start = main.indexOf('async function createWindow(')
    expect(start).toBeGreaterThan(-1)
    const body = main.slice(start, main.indexOf('\n}\n', start))
    // The guard must be wired onto the window's own web contents right after construction.
    expect(body).toMatch(/const win = new BrowserWindow\(/)
    expect(body).toMatch(/installNavigationGuard\(win\.webContents,/)
  })

  it('keeps the app window on its own page and never opens a second window', () => {
    const listeners = new Map<string, (event: { preventDefault(): void }, url: string) => void>()
    let windowOpenHandler: ((details: { url: string }) => { action: string }) | undefined
    const openExternal = vi.fn()
    installNavigationGuard(
      {
        on: (event: string, listener: unknown) => { listeners.set(event, listener as (event: { preventDefault(): void }, url: string) => void) },
        setWindowOpenHandler: (handler) => { windowOpenHandler = handler },
        setWebRTCIPHandlingPolicy: vi.fn(),
      },
      { devServerOrigin: null, appOrigin: 'app://poutine' },
      { openExternal },
    )
    for (const event of ['will-navigate', 'will-redirect']) {
      const stray = { preventDefault: vi.fn() }
      listeners.get(event)?.(stray, 'https://attacker.invalid/')
      expect(stray.preventDefault).toHaveBeenCalled()
      const own = { preventDefault: vi.fn() }
      listeners.get(event)?.(own, 'app://poutine/index.html#/tasks')
      expect(own.preventDefault).not.toHaveBeenCalled()
      // The renderer is no longer a file:// page: no file: url is the app's own.
      const file = { preventDefault: vi.fn() }
      listeners.get(event)?.(file, 'file:///Applications/Poutine.app/Contents/Resources/app/dist/index.html')
      expect(file.preventDefault).toHaveBeenCalled()
    }
    expect(windowOpenHandler?.({ url: 'https://example.com/' })).toEqual({ action: 'deny' })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/')
    expect(windowOpenHandler?.({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' })
    expect(openExternal).toHaveBeenCalledTimes(1)
  })
})

describe('packaged Electron fuses', () => {
  it('turns off run-as-node, NODE_OPTIONS and inspector flags in packaged builds', () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as { build: { electronFuses?: Record<string, boolean> } }
    expect(pkg.build.electronFuses).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
    })
  })

  it('runs the app window sandboxed, isolated, without Node integration or <webview>, and with suppressible dialogs (SEC-1, SC5)', () => {
    const shared = { preload: '/app/preload.cjs', sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, safeDialogs: true, backgroundThrottling: true }
    expect(appWindowWebPreferences('/app/preload.cjs', { isPackaged: true })).toEqual({ ...shared, devTools: false })
    expect(appWindowWebPreferences('/app/preload.cjs', { isPackaged: false })).toEqual({ ...shared, devTools: true })
  })

  it('gives file:// pages no extra privileges and loads app code only from the integrity-checked asar (SEC-1)', () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as { build: { electronFuses?: Record<string, boolean> } }
    expect(pkg.build.electronFuses).toMatchObject({
      grantFileProtocolExtraPrivileges: false,
      onlyLoadAppFromAsar: true,
      enableEmbeddedAsarIntegrityValidation: true,
    })
  })
})
