import { describe, expect, it } from 'vitest'
import {
  browserClipProbeScript,
  createBrowserHost,
  type BrowserViewAdapter,
  type BrowserViewEventHandlers,
} from './browserHost'
import type { BrowserPanelHostState } from '../src/platform/browserPanelTypes'

type MockView = BrowserViewAdapter & {
  loaded: string[]
  bounds: Array<{ x: number; y: number; width: number; height: number }>
  visible: boolean[]
  destroyed: boolean
  handlers: BrowserViewEventHandlers
  url: string
  title: string
  executed: string[]
  finds: string[]
  navigations: string[]
}

function makeHarness(options: {
  probeResult?: unknown
  screenshots?: { fullDataUrl: string; thumbnailDataUrl: string } | null
} = {}) {
  const views = new Map<string, MockView>()
  const states: BrowserPanelHostState[] = []
  const historyRecords: Array<{ url: string; title?: string }> = []
  const titleUpdates: Array<{ url: string; title: string }> = []
  const forwarded: Array<{ panelId: string; key: unknown }> = []
  const host = createBrowserHost({
    createView: (panelId, handlers) => {
      const view: MockView = {
        loaded: [],
        bounds: [],
        visible: [],
        destroyed: false,
        handlers,
        url: '',
        title: '',
        executed: [],
        finds: [],
        navigations: [],
        loadUrl: (url) => {
          view.url = url
          view.loaded.push(url)
        },
        goBack: () => { view.navigations.push('back') },
        goForward: () => { view.navigations.push('forward') },
        reload: () => { view.navigations.push('reload') },
        stop: () => undefined,
        findInPage: (query, options) => { view.finds.push(`${query}|${options.forward ? 'fwd' : 'back'}|${options.next ? 'next' : 'new'}`) },
        stopFindInPage: () => { view.finds.push('stop') },
        setBounds: (rect) => { view.bounds.push(rect) },
        setVisible: (visible) => { view.visible.push(visible) },
        destroy: () => { view.destroyed = true },
        currentUrl: () => view.url,
        currentTitle: () => view.title,
        isLoading: () => false,
        canGoBack: () => false,
        canGoForward: () => false,
        executeJavaScript: (script) => {
          view.executed.push(script)
          return Promise.resolve(options.probeResult ?? null)
        },
        captureScreenshots: () => Promise.resolve(options.screenshots ?? null),
      }
      views.set(panelId, view)
      return view
    },
    history: {
      record: (entry) => { historyRecords.push(entry); return Promise.resolve() },
      updateTitle: (url, title) => { titleUpdates.push({ url, title }); return Promise.resolve() },
    },
    emitState: (state) => { states.push(state) },
    forwardKey: (panelId, key) => { forwarded.push({ panelId, key }) },
  })
  return { host, views, states, historyRecords, titleUpdates, forwarded }
}

describe('createBrowserHost', () => {
  it('creates one view per panel id and loads a sanitized initial url', () => {
    const { host, views } = makeHarness()
    host.ensure('browser:1', 'https://example.com')
    host.ensure('browser:1', 'https://other.example')
    expect(views.size).toBe(1)
    expect(views.get('browser:1')?.loaded).toEqual(['https://example.com/'])
  })

  it('refuses non-http(s) initial urls', () => {
    const { host, views } = makeHarness()
    host.ensure('browser:1', 'file:///etc/passwd')
    expect(views.get('browser:1')?.loaded).toEqual([])
  })

  it('enforces the scheme policy on navigate and reports the block', () => {
    const { host, views, states } = makeHarness()
    host.ensure('browser:1')
    expect(host.navigate('browser:1', 'javascript:alert(1)')).toEqual({ ok: false, reason: 'blocked-url' })
    expect(views.get('browser:1')?.loaded).toEqual([])
    expect(states.at(-1)?.blockedUrl).toBe('javascript:alert(1)')
    expect(host.navigate('browser:1', 'https://example.com/page')).toEqual({ ok: true })
    expect(views.get('browser:1')?.loaded).toEqual(['https://example.com/page'])
    expect(host.navigate('missing', 'https://example.com')).toEqual({ ok: false, reason: 'no-panel' })
  })

  it('runs app shortcuts and the browser keys typed in the page, and leaves other keys to the page (SM2)', () => {
    const { host, views, forwarded } = makeHarness()
    host.ensure('browser:1')
    const view = views.get('browser:1')!
    const key = (init: { key: string; code: string; meta?: boolean; control?: boolean; shift?: boolean; isAutoRepeat?: boolean; type?: string }) =>
      view.handlers.onKeyInput({ type: 'keyDown', meta: false, control: false, shift: false, alt: false, ...init })
    expect(key({ key: 'w', code: 'KeyW', meta: true })).toBe(true)
    expect(key({ key: 'k', code: 'KeyK', meta: true })).toBe(true)
    expect(key({ key: ',', code: 'Comma', meta: true })).toBe(true)
    expect(key({ key: 'Tab', code: 'Tab', control: true })).toBe(true)
    expect(key({ key: 'l', code: 'KeyL', meta: true })).toBe(true)
    expect(key({ key: '[', code: 'BracketLeft', meta: true })).toBe(true)
    expect(key({ key: ']', code: 'BracketRight', meta: true })).toBe(true)
    expect(key({ key: 'r', code: 'KeyR', meta: true })).toBe(true)
    // A held chord runs once; a plain letter, Ctrl+K (Cocoa editing) and a key up go to the page.
    expect(key({ key: 'w', code: 'KeyW', meta: true, isAutoRepeat: true })).toBe(true)
    expect(key({ key: 'a', code: 'KeyA' })).toBe(false)
    expect(key({ key: 'k', code: 'KeyK', control: true })).toBe(false)
    expect(key({ key: 'w', code: 'KeyW', meta: true, type: 'keyUp' })).toBe(false)
    expect(forwarded).toEqual([
      { panelId: 'browser:1', key: { type: 'command', id: 'navigate.closeTab' } },
      { panelId: 'browser:1', key: { type: 'command', id: 'commandPalette.open' } },
      { panelId: 'browser:1', key: { type: 'command', id: 'file.openSettings' } },
      { panelId: 'browser:1', key: { type: 'command', id: 'navigate.nextTab' } },
      { panelId: 'browser:1', key: { type: 'focusAddress' } },
    ])
    expect(view.navigations).toEqual(['back', 'forward', 'reload'])
  })

  it('records committed navigations into history and back-fills titles', () => {
    const { host, views, historyRecords, titleUpdates } = makeHarness()
    host.ensure('browser:1')
    const view = views.get('browser:1')!
    view.url = 'https://example.com/'
    view.handlers.onNavigated('https://example.com/', false)
    view.title = 'Example Domain'
    view.handlers.onTitleUpdated('Example Domain')
    expect(historyRecords).toEqual([{ url: 'https://example.com/', title: '' }])
    expect(titleUpdates).toEqual([{ url: 'https://example.com/', title: 'Example Domain' }])
  })

  it('emits state snapshots on navigation and loading changes', () => {
    const { host, views, states } = makeHarness()
    host.ensure('browser:1')
    const view = views.get('browser:1')!
    view.url = 'https://example.com/'
    view.title = 'Example'
    view.handlers.onLoadingChanged(true)
    const last = states.at(-1)
    expect(last).toMatchObject({ panelId: 'browser:1', url: 'https://example.com/', title: 'Example' })
  })

  it('rounds and clamps bounds updates', () => {
    const { host, views } = makeHarness()
    host.ensure('browser:1')
    host.setBounds('browser:1', { x: -3.4, y: 10.6, width: 800.2, height: 0 })
    expect(views.get('browser:1')?.bounds).toEqual([{ x: 0, y: 11, width: 800, height: 0 }])
  })

  it('finds in the page: a new query starts a search, the same query steps, close clears (not the app window)', () => {
    const { host, views } = makeHarness()
    expect(host.find('browser:1', 'cat', false)).toEqual({ ok: false, reason: 'no-panel' })
    host.ensure('browser:1')
    expect(host.find('browser:1', 'cat', false)).toEqual({ ok: true })
    host.find('browser:1', 'cat', false)
    host.find('browser:1', 'cat', true)
    host.find('browser:1', 'dog', false)
    host.find('browser:1', '', false)
    host.stopFind('browser:1')
    host.find('browser:1', 'dog', false)
    expect(views.get('browser:1')?.finds).toEqual(['cat|fwd|new', 'cat|fwd|next', 'cat|back|next', 'dog|fwd|new', 'stop', 'dog|fwd|new'])
  })

  it('destroys views individually and in bulk', () => {
    const { host, views } = makeHarness()
    host.ensure('browser:1')
    host.ensure('browser:2')
    host.destroy('browser:1')
    expect(views.get('browser:1')?.destroyed).toBe(true)
    expect(host.panelIds()).toEqual(['browser:2'])
    host.destroyAll()
    expect(views.get('browser:2')?.destroyed).toBe(true)
    expect(host.panelIds()).toEqual([])
  })

  it('reloads every open page at once', () => {
    const { host, views } = makeHarness()
    host.ensure('browser:1')
    host.ensure('browser:2')
    host.reloadAll()
    expect(views.get('browser:1')?.navigations).toEqual(['reload'])
    expect(views.get('browser:2')?.navigations).toEqual(['reload'])
  })

  describe('clip', () => {
    const probeResult = {
      html: '<html><head><title>Probe Title</title></head><body><article><p>Body text of the page.</p></article></body></html>',
      selection: '  Selected passage.  ',
      title: 'Probe Title',
      url: 'https://example.com/article',
    }

    it('builds the clip payload from the probe, selection, and screenshots', async () => {
      const screenshots = { fullDataUrl: 'data:image/png;base64,AAA', thumbnailDataUrl: 'data:image/png;base64,BBB' }
      const { host, views } = makeHarness({ probeResult, screenshots })
      host.ensure('browser:1', 'https://example.com/article')
      const view = views.get('browser:1')!
      view.url = 'https://example.com/article'
      const payload = await host.clip('browser:1')
      expect(view.executed).toEqual([browserClipProbeScript])
      expect(payload).toEqual({
        title: 'Probe Title',
        url: 'https://example.com/article',
        pageHtml: probeResult.html,
        excerpt: 'Selected passage.',
        screenshot: screenshots,
      })
    })

    it('omits the screenshot when capture fails and falls back to view title', async () => {
      const { host, views } = makeHarness({ probeResult: { html: '<html></html>', selection: '', title: '', url: '' }, screenshots: null })
      host.ensure('browser:1')
      const view = views.get('browser:1')!
      view.url = 'https://example.com/'
      view.title = 'View Title'
      const payload = await host.clip('browser:1')
      expect(payload).toEqual({
        title: 'View Title',
        url: 'https://example.com/',
        pageHtml: '<html></html>',
        excerpt: '',
      })
    })

    it('returns null for unknown panels or non-web pages', async () => {
      const { host, views } = makeHarness()
      expect(await host.clip('missing')).toBeNull()
      host.ensure('browser:1')
      views.get('browser:1')!.url = ''
      expect(await host.clip('browser:1')).toBeNull()
    })

    it('never trusts a page-supplied url that disagrees with the real navigated url (B2)', async () => {
      // A malicious page can override window.location/String and make the
      // probe report any url it likes; the clip must always use the
      // adapter's own currentUrl(), never the probe's.
      const { host, views } = makeHarness({
        probeResult: { html: '<html></html>', selection: '', title: 'Spoofed title', url: 'https://evil.example/phish' },
      })
      host.ensure('browser:1')
      const view = views.get('browser:1')!
      view.url = 'https://example.com/real'
      const payload = await host.clip('browser:1')
      expect(payload?.url).toBe('https://example.com/real')
    })

    it('caps the clipped page html so a huge or hostile page cannot balloon the payload', async () => {
      const hugeHtml = `<html>${'a'.repeat(3_000_000)}</html>`
      const { host, views } = makeHarness({ probeResult: { html: hugeHtml, selection: '', title: '', url: '' } })
      host.ensure('browser:1')
      views.get('browser:1')!.url = 'https://example.com/'
      const payload = await host.clip('browser:1')
      expect(payload?.pageHtml.length).toBeLessThanOrEqual(2_000_000)
    })
  })
})
