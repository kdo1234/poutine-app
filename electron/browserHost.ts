/**
 * Main-process host for in-app browser panels (docs/in-app-browser-design.md).
 *
 * Owns one WebContentsView per browser panel id: create/destroy/navigate/
 * resize, navigation + title events forwarded to the renderer, committed
 * navigations recorded into the device-local history store, and the
 * first-party clip probe. Electron objects are injected through the
 * BrowserViewAdapter so the host logic stays unit-testable; main.ts provides
 * the WebContentsView-backed adapter factory.
 *
 * Security: the embedded page is untrusted web content. Only http/https
 * navigations are allowed (sanitizeBrowserNavigationUrl — shared with the
 * renderer address bar), no preload is installed into the page, and the only
 * injection is the one-shot clip probe, run at clip time in a dedicated
 * isolated world (executeJavaScriptInIsolatedWorld, browserClipProbeWorldId)
 * so the page cannot tamper with the globals it reads.
 */
import { sanitizeBrowserNavigationUrl } from '../src/domain/browserAddress'

import type { PoutineAppCommandId } from '../src/platform/appCommandTypes'
import { browserViewKeyFor, type BrowserViewInput } from './browserViewKeys'
import type { BrowserFindResult, BrowserNavigateResult, BrowserPanelCommandResult, BrowserPanelHostState } from '../src/platform/browserPanelTypes'
export type BrowserViewRect = { x: number; y: number; width: number; height: number }

export type BrowserViewEventHandlers = {
  /** Committed main-frame navigation (including in-page). */
  onNavigated: (url: string, inPage: boolean) => void
  onTitleUpdated: (title: string) => void
  onFaviconUpdated: (faviconUrl: string) => void
  onLoadingChanged: (loading: boolean) => void
  /** A navigation was blocked by the scheme policy. */
  onNavigationBlocked: (url: string) => void
  /** A key typed in the page (`before-input-event`); true: the app took it, so the page and menu don't get it (SM2). */
  onKeyInput: (input: BrowserViewInput) => boolean
}

export type BrowserViewAdapter = {
  loadUrl: (url: string) => void
  goBack: () => void
  goForward: () => void
  reload: () => void
  stop: () => void
  /** Electron's findInPage on the page: `next` continues the last search, else it starts one. */
  findInPage: (query: string, options: { forward: boolean; next: boolean }) => void
  stopFindInPage: () => void
  setBounds: (rect: BrowserViewRect) => void
  setVisible: (visible: boolean) => void
  destroy: () => void
  currentUrl: () => string
  currentTitle: () => string
  isLoading: () => boolean
  canGoBack: () => boolean
  canGoForward: () => boolean
  executeJavaScript: (script: string) => Promise<unknown>
  /** capturePage + nativeImage thumbnail, as data URLs; null when capture fails. */
  captureScreenshots: () => Promise<{ fullDataUrl: string; thumbnailDataUrl: string } | null>
}

type BrowserHostHistory = {
  record: (entry: { url: string; title?: string; visitedAt?: string }) => Promise<void>
  updateTitle: (url: string, title: string) => Promise<void>
}

export type BrowserHostDeps = {
  createView: (panelId: string, handlers: BrowserViewEventHandlers) => BrowserViewAdapter
  history: BrowserHostHistory
  emitState: (state: BrowserPanelHostState) => void
  /** An app command, or ⌘L for the panel's address field, typed while the panel's page has focus (SM2). */
  forwardKey: (panelId: string, key: { type: 'command'; id: PoutineAppCommandId } | { type: 'focusAddress' }) => void
}

/** Payload shape accepted by the existing extension clip endpoint (handleBrowserClip). */
export type BrowserClipPayload = {
  title: string
  url: string
  pageHtml: string
  excerpt: string
  screenshot?: { fullDataUrl: string; thumbnailDataUrl: string }
}

export const browserClipProbeScript = `(() => ({
  html: document.documentElement ? document.documentElement.outerHTML : '',
  selection: (() => { try { return String(window.getSelection ? window.getSelection() : '') } catch { return '' } })(),
  title: document.title || '',
}))()`

/**
 * Dedicated isolated-world id for the clip probe (contents.executeJavaScriptInIsolatedWorld).
 * Running it outside the page's main world means a page cannot override
 * globals (String, document.title's getter, …) the probe depends on.
 */
export const browserClipProbeWorldId = 1893

/** Hard cap on clipped page HTML — a huge or hostile page must not balloon the clip payload. */
const browserClipMaxHtmlLength = 2_000_000

type PanelEntry = {
  view: BrowserViewAdapter
  faviconUrl: string
  blockedUrl?: string
  /** The query of the page's current find, so the same query goes to the next match. */
  findQuery?: string
}

export function createBrowserHost(deps: BrowserHostDeps) {
  const panels = new Map<string, PanelEntry>()

  function stateFor(panelId: string): BrowserPanelHostState | null {
    const entry = panels.get(panelId)
    if (!entry) return null
    return {
      panelId,
      url: entry.view.currentUrl(),
      title: entry.view.currentTitle(),
      loading: entry.view.isLoading(),
      canGoBack: entry.view.canGoBack(),
      canGoForward: entry.view.canGoForward(),
      faviconUrl: entry.faviconUrl,
      ...(entry.blockedUrl ? { blockedUrl: entry.blockedUrl } : {}),
    }
  }

  function emit(panelId: string) {
    const state = stateFor(panelId)
    if (state) deps.emitState(state)
  }

  function ensure(panelId: string, initialUrl?: string): BrowserPanelHostState | null {
    const existing = panels.get(panelId)
    if (existing) return stateFor(panelId)
    const entry: PanelEntry = {
      faviconUrl: '',
      view: deps.createView(panelId, {
        onNavigated: (url, _inPage) => {
          const current = panels.get(panelId)
          if (current) current.blockedUrl = undefined
          const safeUrl = sanitizeBrowserNavigationUrl(url)
          if (safeUrl) void deps.history.record({ url: safeUrl, title: panels.get(panelId)?.view.currentTitle() ?? '' })
          emit(panelId)
        },
        onTitleUpdated: (title) => {
          const url = sanitizeBrowserNavigationUrl(panels.get(panelId)?.view.currentUrl())
          if (url && title.trim()) void deps.history.updateTitle(url, title)
          emit(panelId)
        },
        onFaviconUpdated: (faviconUrl) => {
          const current = panels.get(panelId)
          if (current) current.faviconUrl = faviconUrl
          emit(panelId)
        },
        onLoadingChanged: () => emit(panelId),
        onNavigationBlocked: (url) => {
          const current = panels.get(panelId)
          if (current) current.blockedUrl = url
          emit(panelId)
        },
        onKeyInput: (input) => {
          const key = browserViewKeyFor(input)
          if (!key) return false
          // A held chord runs once (a held ⌘W must not close tab after tab); the page still doesn't get it.
          if (input.isAutoRepeat) return true
          const view = panels.get(panelId)?.view
          if (key.type === 'command') deps.forwardKey(panelId, key)
          else if (key.action === 'focusAddress') deps.forwardKey(panelId, { type: 'focusAddress' })
          else if (key.action === 'back') view?.goBack()
          else if (key.action === 'forward') view?.goForward()
          else view?.reload()
          return true
        },
      }),
    }
    panels.set(panelId, entry)
    const safeInitial = sanitizeBrowserNavigationUrl(initialUrl)
    if (safeInitial) entry.view.loadUrl(safeInitial)
    return stateFor(panelId)
  }

  function navigate(panelId: string, url: string): BrowserNavigateResult {
    const entry = panels.get(panelId)
    if (!entry) return { ok: false, reason: 'no-panel' }
    const safeUrl = sanitizeBrowserNavigationUrl(url)
    if (!safeUrl) {
      entry.blockedUrl = String(url ?? '')
      emit(panelId)
      return { ok: false, reason: 'blocked-url' }
    }
    entry.blockedUrl = undefined
    entry.view.loadUrl(safeUrl)
    return { ok: true }
  }

  function withView(panelId: string, action: (view: BrowserViewAdapter) => void): BrowserPanelCommandResult {
    const entry = panels.get(panelId)
    if (!entry) return { ok: false, reason: 'no-panel' }
    action(entry.view)
    return { ok: true as const }
  }

  /** Find in the page (not the app window): a new query starts a search, the same query steps to the next or previous match. */
  function find(panelId: string, query: string, backwards: boolean): BrowserFindResult {
    const entry = panels.get(panelId)
    if (!entry) return { ok: false, reason: 'no-panel' }
    if (!query) return { ok: false, reason: 'empty-query' }
    entry.view.findInPage(query, { forward: !backwards, next: entry.findQuery === query })
    entry.findQuery = query
    return { ok: true as const }
  }

  function stopFind(panelId: string): BrowserPanelCommandResult {
    const entry = panels.get(panelId)
    if (!entry) return { ok: false, reason: 'no-panel' }
    entry.findQuery = undefined
    entry.view.stopFindInPage()
    return { ok: true as const }
  }

  async function clip(panelId: string): Promise<BrowserClipPayload | null> {
    const entry = panels.get(panelId)
    if (!entry) return null
    // The url always comes from the adapter (Electron's own webContents.getURL()),
    // never from the in-page probe — a page can override its own globals (window.String,
    // location getters, …) and make the probe report any url it likes (B2).
    const url = sanitizeBrowserNavigationUrl(entry.view.currentUrl())
    if (!url) return null
    const probe = await entry.view.executeJavaScript(browserClipProbeScript) as {
      html?: unknown; selection?: unknown; title?: unknown
    } | null
    const screenshot = await entry.view.captureScreenshots()
    const html = typeof probe?.html === 'string' ? probe.html : ''
    return {
      title: typeof probe?.title === 'string' && probe.title.trim() ? probe.title.trim() : entry.view.currentTitle(),
      url,
      pageHtml: html.length > browserClipMaxHtmlLength ? html.slice(0, browserClipMaxHtmlLength) : html,
      excerpt: typeof probe?.selection === 'string' ? probe.selection.trim() : '',
      ...(screenshot ? { screenshot } : {}),
    }
  }

  function destroy(panelId: string) {
    const entry = panels.get(panelId)
    if (!entry) return
    panels.delete(panelId)
    entry.view.destroy()
  }

  return {
    ensure,
    navigate,
    goBack: (panelId: string) => withView(panelId, (view) => view.goBack()),
    goForward: (panelId: string) => withView(panelId, (view) => view.goForward()),
    reload: (panelId: string) => withView(panelId, (view) => view.reload()),
    stop: (panelId: string) => withView(panelId, (view) => view.stop()),
    setBounds: (panelId: string, rect: BrowserViewRect) => withView(panelId, (view) => view.setBounds({
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(0, Math.round(rect.width)),
      height: Math.max(0, Math.round(rect.height)),
    })),
    setVisible: (panelId: string, visible: boolean) => withView(panelId, (view) => view.setVisible(visible)),
    find,
    stopFind,
    clip,
    destroy,
    destroyAll: () => {
      for (const panelId of [...panels.keys()]) destroy(panelId)
    },
    panelIds: () => [...panels.keys()],
    /** Reloads every open page: after the browsing data is cleared a page keeps its in-memory state and sign-in until it reloads. */
    reloadAll: () => {
      for (const entry of panels.values()) entry.view.reload()
    },
  }
}

export type BrowserHost = ReturnType<typeof createBrowserHost>
