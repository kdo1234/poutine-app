import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserClipTooLargeReason, maxBrowserClipBodyBytes } from '../../electron/security'
import { at } from '../test/at';
import { scalarText } from '../domain/scalarText'

const extensionRoot = resolve(__dirname, '../../browser-extension/poutine-clipper')

function runRawExtensionScript(name: 'shared.js' | 'background.js' | 'options.js' | 'popup.js') {
  const source = readFileSync(resolve(extensionRoot, name), 'utf8')
  new Function(`${source}\n;globalThis.PoutineClipper = typeof PoutineClipper !== 'undefined' ? PoutineClipper : globalThis.PoutineClipper`)()
}

function installSharedExtensionScript() {
  if ((globalThis as { PoutineClipper?: unknown }).PoutineClipper) return
  runRawExtensionScript('shared.js')
}

function runExtensionScript(name: 'background.js' | 'options.js' | 'popup.js') {
  Object.defineProperty(globalThis, 'importScripts', {
    configurable: true,
    value: (...names: string[]) => names.forEach((scriptName) => runRawExtensionScript(scriptName as 'shared.js')),
  })
  if (name !== 'background.js') installSharedExtensionScript()
  runRawExtensionScript(name)
}

function extensionCss(name: string) {
  return readFileSync(resolve(extensionRoot, name), 'utf8')
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** The options page with `stored` in the extension's local storage, after it loaded. */
async function openOptionsPage(stored: Record<string, unknown>, darkMode: boolean) {
  const browser = createPromiseBrowserApi()
  for (const [key, value] of Object.entries(stored)) browser.__stores.localStore.set(key, value)
  Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
  document.body.innerHTML = `
    <input id="server-port" />
    <input id="pairing-code" />
    <button id="save"></button>
    <div id="status" hidden></div>
    <img id="brand-icon" />
  `
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: darkMode, addEventListener: vi.fn() }) })
  runExtensionScript('options.js')
  await flush()
  return browser
}

function renderPopupDom() {
  document.body.innerHTML = `
    <div id="status" hidden></div>
    <textarea id="markdown"></textarea>
    <input id="task-title" />
    <input id="urgent" type="checkbox" />
    <input id="due-date" />
    <input id="owner" />
    <ul id="owner-options" hidden></ul>
    <small id="owner-error" hidden></small>
    <input id="server-port" />
    <input id="save-port-default" type="checkbox" />
    <img id="brand-icon" />
    <button id="cancel"></button>
    <button id="save"></button>
    <div id="save-error" hidden></div>
  `
}

function createPromiseBrowserApi() {
  const localStore = new Map<string, unknown>()
  const sessionStore = new Map<string, unknown>()
  const installedListeners: Function[] = []
  const startupListeners: Function[] = []
  const contextMenuListeners: Function[] = []
  const browser = {
    storage: {
      local: {
        async get(keys: Record<string, unknown> | string[] | string) {
          if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, localStore.get(key)]))
          if (typeof keys === 'string') return { [keys]: localStore.get(keys) }
          return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, localStore.get(key) ?? fallback]))
        },
        async set(values: Record<string, unknown>) {
          Object.entries(values).forEach(([key, value]) => localStore.set(key, value))
        },
      },
      session: {
        async get(keys: string[] | string) {
          const normalized = Array.isArray(keys) ? keys : [keys]
          return Object.fromEntries(normalized.map((key) => [key, sessionStore.get(key)]))
        },
        async set(values: Record<string, unknown>) {
          Object.entries(values).forEach(([key, value]) => sessionStore.set(key, value))
        },
        async remove(keys: string[] | string) {
          const normalized = Array.isArray(keys) ? keys : [keys]
          normalized.forEach((key) => sessionStore.delete(key))
        },
      },
    },
    runtime: {
      onInstalled: { addListener: vi.fn((listener: Function) => installedListeners.push(listener)) },
      onStartup: { addListener: vi.fn((listener: Function) => startupListeners.push(listener)) },
      getURL: vi.fn((path: string) => `moz-extension://poutine/${path}`),
    },
    contextMenus: {
      create: vi.fn(),
      onClicked: { addListener: vi.fn((listener: Function) => contextMenuListeners.push(listener)) },
    },
    tabs: {
      create: vi.fn(async () => ({ id: 3 })),
      query: vi.fn(async () => [{ id: 10, windowId: 20, title: 'Example page', url: 'https://example.test/page' }]),
      update: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      captureVisibleTab: vi.fn(async () => {
        throw new Error('Screenshot unavailable')
      }),
    },
    scripting: {
      executeScript: vi.fn(async () => [{ result: 'Selected text' }]),
    },
    windows: {
      update: vi.fn(async () => undefined),
    },
    __stores: { localStore, sessionStore },
    __listeners: { installedListeners, startupListeners, contextMenuListeners },
  }
  return browser
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (globalThis as { browser?: unknown }).browser
  delete (globalThis as { chrome?: unknown }).chrome
  delete (globalThis as { importScripts?: unknown }).importScripts
  delete (globalThis as { PoutineClipper?: unknown }).PoutineClipper
})

describe('browser extension', () => {
  it('keeps all extension version declarations in sync', () => {
    const version = readFileSync(resolve(extensionRoot, 'VERSION'), 'utf8').trim()
    const manifest = JSON.parse(readFileSync(resolve(extensionRoot, 'manifest.json'), 'utf8')) as { version?: string }
    const shared = readFileSync(resolve(extensionRoot, 'shared.js'), 'utf8')

    expect(manifest.version).toBe(version)
    expect(shared).toContain(`const EXTENSION_VERSION = '${version}'`)
  })

  it('keeps the popup shell wide enough for Chrome extension rendering', () => {
    const css = extensionCss('popup.css')

    expect(css).toMatch(/body\s*{[^}]*width:\s*420px;[^}]*min-width:\s*420px;[^}]*max-width:\s*420px;[^}]*overflow:\s*hidden;/s)
    expect(css).toMatch(/main\s*{[^}]*max-height:\s*600px;[^}]*overflow-y:\s*auto;/s)
    expect(css).toMatch(/\.task-grid\s*{[^}]*grid-template-columns:\s*auto minmax\(120px,\s*1fr\) minmax\(140px,\s*1fr\);/s)
    expect(css).toMatch(/footer\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto;/s)
  })

  it('registers the clip-selection context menu and stores a pending clip before opening the popup', async () => {
    const browser = createPromiseBrowserApi()
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) })) as unknown as typeof fetch

    runExtensionScript('background.js')
    await at(browser.__listeners.installedListeners, 0)()
    await flush()
    await flush()
    await at(browser.__listeners.contextMenuListeners, 0)(
      { menuItemId: 'clip-selection-to-poutine', selectionText: 'Selected quote' },
      { id: 11, windowId: 22, title: 'Source page', url: 'https://example.test/source' },
    )

    expect(browser.contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({
      id: 'clip-selection-to-poutine',
      contexts: ['selection'],
    }))
    expect(browser.__stores.sessionStore.get('pendingPoutineClip')).toEqual(expect.objectContaining({
      excerpt: 'Selected quote',
      title: 'Source page',
    }))
    expect(browser.tabs.create).toHaveBeenCalledWith({ url: 'moz-extension://poutine/popup.html?context=selection' })
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:48735/api/extension/heartbeat', expect.any(Object))
  })

  it('keeps background startup recoverable when heartbeat cannot connect', async () => {
    const browser = createPromiseBrowserApi()
    browser.__stores.localStore.set('poutinePort', 49876)
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    globalThis.fetch = vi.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch

    runExtensionScript('background.js')
    at(browser.__listeners.startupListeners, 0)()
    await flush()

    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:49876/api/extension/heartbeat', expect.any(Object))
    expect(browser.contextMenus.create).not.toHaveBeenCalled()
  })

  it('ignores unrelated context menu clicks without opening the popup', async () => {
    const browser = createPromiseBrowserApi()
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) })) as unknown as typeof fetch

    runExtensionScript('background.js')
    await at(browser.__listeners.contextMenuListeners, 0)(
      { menuItemId: 'not-poutine', selectionText: 'Selected quote' },
      { id: 11, windowId: 22, title: 'Source page', url: 'https://example.test/source' },
    )

    expect(browser.__stores.sessionStore.get('pendingPoutineClip')).toBeUndefined()
    expect(browser.tabs.create).not.toHaveBeenCalled()
  })

  it('normalizes and persists the configured server port from the options page', async () => {
    const browser = await openOptionsPage({ poutinePort: '70000' }, false)

    const field = document.querySelector<HTMLInputElement>('#server-port')!
    expect(field.value).toBe('48735')

    field.value = '49876'
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()

    expect(browser.__stores.localStore.get('poutinePort')).toBe(49876)
    expect(document.querySelector('#status')?.textContent).toBe('Saved')
  })

  it('stores the pairing code from the options page and sends it with every request to Poutine (R31)', async () => {
    const browser = await openOptionsPage({}, false)
    document.querySelector<HTMLInputElement>('#pairing-code')!.value = '  code_abcdefghijkl '
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()
    expect(browser.__stores.localStore.get('poutinePairingCode')).toBe('code_abcdefghijkl')

    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }) as Response)
    vi.stubGlobal('fetch', fetchMock)
    runExtensionScript('background.js')
    for (const listener of browser.__listeners.installedListeners) (listener as () => void)()
    await flush()
    await flush()
    const init = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1]
    expect(init?.headers).toEqual({ 'content-type': 'application/json', 'x-poutine-pairing-code': 'code_abcdefghijkl' })
  })

  it('saves options with Enter and falls back invalid ports to the default', async () => {
    const browser = await openOptionsPage({}, true)

    const field = document.querySelector<HTMLInputElement>('#server-port')!
    field.value = 'bad-port'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()

    expect(field.value).toBe('48735')
    expect(browser.__stores.localStore.get('poutinePort')).toBe(48735)
    expect(document.querySelector<HTMLImageElement>('#brand-icon')?.src).toContain('icons/icon-dark.svg')
  })

  it('saves a popup clip with markdown, owner, task fields, and screenshot fallback', async () => {
    const browser = createPromiseBrowserApi()
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = scalarText(input)
      if (url.endsWith('/api/status')) {
        return { ok: true, json: async () => ({ ok: true, currentUserId: 'person_susie', currentUser: { id: 'person_susie', label: 'Susie Example' } }) } as Response
      }
      if (url.endsWith('/api/extension/heartbeat')) return { ok: true, json: async () => ({ ok: true }) } as Response
      if (url.endsWith('/api/clip')) {
        const body = JSON.parse(scalarText(init?.body))
        expect(body).toEqual(expect.objectContaining({
          title: 'Example page',
          url: 'https://example.test/page',
          excerpt: 'Selected text',
          noteMarkdown: expect.stringContaining('[Example page](https://example.test/page)'),
          screenshot: { fullDataUrl: '', thumbnailDataUrl: '' },
          task: expect.objectContaining({
            title: 'Follow up',
            ownerId: 'person_susie',
            dueDate: '2026-05-19',
            urgent: true,
          }),
        }))
        return { ok: true, json: async () => ({ ok: true, taskId: 'task_saved' }) } as Response
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    runExtensionScript('popup.js')
    await flush()
    await flush()
    await flush()

    document.querySelector<HTMLInputElement>('#task-title')!.value = 'Follow up'
    document.querySelector<HTMLInputElement>('#due-date')!.value = '2026-05-19'
    document.querySelector<HTMLInputElement>('#urgent')!.checked = true
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()
    await flush()

    expect(document.querySelector('#status')?.textContent).toBe('Created source, note, and task')
  })

  function popupWithPeople(people: Array<{ id: string; label: string }>, clips: unknown[]) {
    const browser = createPromiseBrowserApi()
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    vi.spyOn(window, 'close').mockImplementation(() => undefined)
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = scalarText(input)
      if (url.endsWith('/api/status')) return { ok: true, json: async () => ({ ok: true, currentUserId: '', currentUser: null }) } as Response
      if (url.endsWith('/api/extension/heartbeat')) return { ok: true, json: async () => ({ ok: true }) } as Response
      if (url.includes('/api/people?q=')) {
        const query = decodeURIComponent(url.split('q=')[1] ?? '').toLowerCase()
        return { ok: true, json: async () => ({ ok: true, people: people.filter((entry) => entry.label.toLowerCase().includes(query)) }) } as Response
      }
      if (url.endsWith('/api/clip')) {
        clips.push(JSON.parse(scalarText(init?.body)))
        return { ok: true, json: async () => ({ ok: true, taskId: 'task_saved' }) } as Response
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as unknown as typeof fetch
  }

  async function typeOwnerAndSave(text: string) {
    runExtensionScript('popup.js')
    for (let index = 0; index < 4; index += 1) await flush()
    document.querySelector<HTMLInputElement>('#task-title')!.value = 'Follow up'
    const owner = document.querySelector<HTMLInputElement>('#owner')!
    owner.value = text
    owner.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector<HTMLButtonElement>('#save')!.click()
    for (let index = 0; index < 4; index += 1) await flush()
  }

  it('never saves typed owner text that matches several people: it stays unresolved and blocks the save (KIND-3)', async () => {
    const clips: unknown[] = []
    popupWithPeople([{ id: 'person_sam_a', label: 'Sam Able' }, { id: 'person_sam_b', label: 'Sam Baker' }], clips)
    await typeOwnerAndSave('Sam')

    expect(clips).toEqual([])
    expect(document.querySelector('#owner-error')?.textContent).toContain('pick the owner from the list')
    expect(document.querySelector('#owner')?.classList.contains('is-unresolved')).toBe(true)
    expect(document.querySelectorAll('#owner-options [role="option"]')).toHaveLength(2)
    expect(document.querySelector<HTMLButtonElement>('#save')!.disabled).toBe(false)
  })

  it('never saves typed owner text that matches nobody', async () => {
    const clips: unknown[] = []
    popupWithPeople([{ id: 'person_sam_a', label: 'Sam Able' }], clips)
    await typeOwnerAndSave('Nobody Here')

    expect(clips).toEqual([])
    expect(document.querySelector('#owner-error')?.textContent).toContain('No person matches')
  })

  it('resolves typed owner text that matches exactly one person to that id, shown in the field', async () => {
    const clips: Array<{ task?: { ownerId?: string } }> = []
    popupWithPeople([{ id: 'person_sam_a', label: 'Sam Able' }, { id: 'person_kim', label: 'Kim Doe' }], clips)
    await typeOwnerAndSave('Kim')

    expect(clips).toHaveLength(1)
    expect(at(clips, 0).task?.ownerId).toBe('person_kim')
    expect(document.querySelector<HTMLInputElement>('#owner')!.value).toBe('Kim Doe')
  })

  it('stores the picked person id, never the label', async () => {
    const clips: Array<{ task?: { ownerId?: string } }> = []
    popupWithPeople([{ id: 'person_sam_a', label: 'Sam Able' }, { id: 'person_sam_b', label: 'Sam Baker' }], clips)
    await typeOwnerAndSave('Sam')
    const option = [...document.querySelectorAll<HTMLElement>('#owner-options [role="option"]')].find((entry) => entry.textContent === 'Sam Baker')!
    option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    document.querySelector<HTMLButtonElement>('#save')!.click()
    for (let index = 0; index < 4; index += 1) await flush()

    expect(clips).toHaveLength(1)
    expect(at(clips, 0).task?.ownerId).toBe('person_sam_b')
  })

  it('closes the popup when cancel is clicked', async () => {
    const browser = createPromiseBrowserApi()
    browser.__stores.sessionStore.set('pendingPoutineClip', {
      tabId: 11,
      windowId: 22,
      title: 'Source page',
      url: 'https://example.test/source',
      excerpt: 'Selected text',
    })
    browser.tabs.query.mockResolvedValue([{ id: 99, windowId: 20, title: 'Poutine Clipper', url: 'moz-extension://poutine/popup.html?context=selection' }])
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    vi.spyOn(window, 'close').mockImplementation(() => undefined)
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = scalarText(input)
      if (url.endsWith('/api/status')) return { ok: true, json: async () => ({ ok: true, people: [] }) } as Response
      if (url.endsWith('/api/extension/heartbeat')) return { ok: true, json: async () => ({ ok: true }) } as Response
      throw new Error(`Unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    runExtensionScript('popup.js')
    await flush()
    await flush()
    await flush()
    document.querySelector<HTMLButtonElement>('#cancel')!.click()
    await flush()

    expect(browser.windows.update).toHaveBeenCalledWith(22, { focused: true })
    expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
    expect(browser.tabs.remove).toHaveBeenCalledWith(99)
    expect(window.close).toHaveBeenCalled()
  })

  it('captures popup screenshots losslessly before applying readable WebP compression', async () => {
    const browser = createPromiseBrowserApi()
    vi.mocked(browser.tabs.captureVisibleTab).mockResolvedValue('data:image/png;base64,raw' as never)
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    Object.defineProperty(globalThis, 'Image', {
      configurable: true,
      value: class {
        naturalWidth = 1400
        naturalHeight = 1000
        width = 1400
        height = 1000
        onload: (() => void) | null = null
        set src(_value: string) {
          setTimeout(() => this.onload?.(), 0)
        }
      },
    })
    const createElement = document.createElement.bind(document)
    const encodes: Array<{ mime: string; quality: number; width: number; height: number }> = []
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName !== 'canvas') return createElement(tagName)
      const canvas = createElement('canvas') as HTMLCanvasElement
      return Object.assign(canvas, {
        getContext: vi.fn(() => ({ drawImage: vi.fn() })),
        toDataURL: vi.fn((mime: string, quality: number) => {
          encodes.push({ mime, quality, width: canvas.width, height: canvas.height })
          return `data:${mime};base64,encoded`
        }),
      })
    }) as typeof document.createElement)
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = scalarText(input)
      if (url.endsWith('/api/status')) return { ok: true, json: async () => ({ ok: true, people: [] }) } as Response
      if (url.endsWith('/api/extension/heartbeat')) return { ok: true, json: async () => ({ ok: true }) } as Response
      if (url.endsWith('/api/clip')) {
        const body = JSON.parse(scalarText(init?.body))
        expect(body.screenshot).toEqual({
          fullDataUrl: 'data:image/webp;base64,encoded',
          thumbnailDataUrl: 'data:image/webp;base64,encoded',
        })
        return { ok: true, json: async () => ({ ok: true, noteId: 'note_saved' }) } as Response
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    runExtensionScript('popup.js')
    await flush()
    await flush()
    await flush()
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()
    await flush()

    expect(browser.tabs.captureVisibleTab).toHaveBeenCalledWith(20, { format: 'png' })
    expect(encodes).toEqual([
      { mime: 'image/webp', quality: 0.82, width: 700, height: 500 },
      { mime: 'image/webp', quality: 0.76, width: 360, height: 257 },
    ])
  })

  it('shows popup connection errors and re-enables save', async () => {
    const browser = createPromiseBrowserApi()
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (scalarText(input).endsWith('/api/status')) return { ok: true, json: async () => ({ ok: true, people: [] }) } as Response
      throw new Error('connection refused')
    }) as unknown as typeof fetch

    runExtensionScript('popup.js')
    await flush()
    await flush()
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()
    await flush()

    expect(document.querySelector('#status')?.textContent).toBe('Unable to save')
    expect(document.querySelector('#save-error')?.textContent).toContain('connection refused')
    expect(document.querySelector<HTMLButtonElement>('#save')!.disabled).toBe(false)
  })

  it('says a clip over the cap is too large before sending it, in the words of the app\'s 413 (SJ8, D-SJ6)', async () => {
    const shared = readFileSync(resolve(extensionRoot, 'shared.js'), 'utf8')
    expect(shared).toContain(`const MAX_CLIP_BODY_BYTES = 15 * 1000 * 1000`)
    expect(shared).toContain(`const CLIP_TOO_LARGE_REASON = '${browserClipTooLargeReason}'`)
    expect(maxBrowserClipBodyBytes).toBe(15 * 1000 * 1000)
    const browser = createPromiseBrowserApi()
    browser.tabs.captureVisibleTab.mockRejectedValue(new Error('permission denied'))
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/api/status')) return { ok: true, json: async () => ({ ok: true, people: [] }) } as Response
      if (url.endsWith('/api/extension/heartbeat')) return { ok: true, json: async () => ({ ok: true }) } as Response
      throw new Error(`Unexpected fetch ${url}`)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    runExtensionScript('popup.js')
    await flush()
    await flush()
    document.querySelector<HTMLTextAreaElement>('#markdown')!.value = 'x'.repeat(maxBrowserClipBodyBytes + 1)
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()
    await flush()

    expect(document.querySelector('#save-error')?.textContent).toBe(browserClipTooLargeReason)
    expect(fetchMock.mock.calls.map(([url]) => url).filter((url) => url.endsWith('/api/clip'))).toEqual([])
  })

  it('shows server rejection reasons from the popup save endpoint', async () => {
    const browser = createPromiseBrowserApi()
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = scalarText(input)
      if (url.endsWith('/api/status')) return { ok: true, json: async () => ({ ok: true, people: [] }) } as Response
      if (url.endsWith('/api/extension/heartbeat')) return { ok: true, json: async () => ({ ok: true }) } as Response
      if (url.endsWith('/api/clip')) return { ok: false, status: 409, json: async () => ({ ok: false, reason: 'Vault is locked' }) } as Response
      throw new Error(`Unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    runExtensionScript('popup.js')
    await flush()
    await flush()
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()
    await flush()

    expect(document.querySelector('#status')?.textContent).toBe('Unable to save')
    expect(document.querySelector('#save-error')?.textContent).toContain('Vault is locked')
    expect(document.querySelector<HTMLButtonElement>('#save')!.disabled).toBe(false)
  })

  it('saves a popup clip even when active tab and screenshot permissions are unavailable', async () => {
    const browser = createPromiseBrowserApi()
    browser.tabs.query.mockResolvedValue([])
    browser.tabs.captureVisibleTab.mockRejectedValue(new Error('permission denied'))
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: browser })
    renderPopupDom()
    Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn() }) })
    vi.spyOn(window, 'close').mockImplementation(() => undefined)
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = scalarText(input)
      if (url.endsWith('/api/status')) return { ok: true, json: async () => ({ ok: true, people: [] }) } as Response
      if (url.endsWith('/api/extension/heartbeat')) return { ok: true, json: async () => ({ ok: true }) } as Response
      if (url.endsWith('/api/clip')) {
        const body = JSON.parse(scalarText(init?.body))
        expect(body).toEqual(expect.objectContaining({
          title: '',
          url: '',
          noteMarkdown: 'Untitled page',
          screenshot: { fullDataUrl: '', thumbnailDataUrl: '' },
        }))
        return { ok: true, json: async () => ({ ok: true, noteId: 'note_saved' }) } as Response
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    runExtensionScript('popup.js')
    await flush()
    await flush()
    document.querySelector<HTMLButtonElement>('#save')!.click()
    await flush()
    await flush()

    expect(document.querySelector('#status')?.textContent).toBe('Created source and note')
    expect(document.querySelector('#save-error')?.textContent).toBe('')
  })
})
