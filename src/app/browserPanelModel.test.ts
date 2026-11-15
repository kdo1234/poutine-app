// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  browserPanelChromeReducer,
  browserViewShouldBeVisible,
  initialBrowserPanelChromeState,
  submitBrowserAddress,
  type BrowserPanelChromeState,
} from './browserPanelModel'
import type { BrowserPanelHostState } from '../platform/browserPanelTypes'

function hostState(overrides: Partial<BrowserPanelHostState> = {}): BrowserPanelHostState {
  return {
    panelId: 'browser:1',
    url: 'https://example.com/',
    title: 'Example',
    loading: false,
    canGoBack: true,
    canGoForward: false,
    faviconUrl: 'https://example.com/favicon.ico',
    ...overrides,
  }
}

describe('browserPanelChromeReducer', () => {
  it('starts from the panel url with the address mirroring it', () => {
    const state = initialBrowserPanelChromeState('https://example.com/')
    expect(state.url).toBe('https://example.com/')
    expect(state.addressDraft).toBe('https://example.com/')
    expect(state.view).toBe('page')
  })

  it('folds host snapshots into the chrome state', () => {
    const state = browserPanelChromeReducer(initialBrowserPanelChromeState(), { type: 'host-state', state: hostState() })
    expect(state).toMatchObject({
      url: 'https://example.com/',
      title: 'Example',
      canGoBack: true,
      canGoForward: false,
      faviconUrl: 'https://example.com/favicon.ico',
      addressDraft: 'https://example.com/',
    })
  })

  it('does not clobber the address draft while the user is editing', () => {
    let state = initialBrowserPanelChromeState('https://example.com/')
    state = browserPanelChromeReducer(state, { type: 'address-focused' })
    state = browserPanelChromeReducer(state, { type: 'address-changed', value: 'poutine rec' })
    state = browserPanelChromeReducer(state, { type: 'host-state', state: hostState({ url: 'https://example.com/next' }) })
    expect(state.addressDraft).toBe('poutine rec')
    expect(state.url).toBe('https://example.com/next')
  })

  it('restores the page url when editing is abandoned', () => {
    let state = browserPanelChromeReducer(initialBrowserPanelChromeState(), { type: 'host-state', state: hostState() })
    state = browserPanelChromeReducer(state, { type: 'address-changed', value: 'half typed' })
    state = browserPanelChromeReducer(state, { type: 'address-blurred' })
    expect(state.addressDraft).toBe('https://example.com/')
    expect(state.addressEditing).toBe(false)
  })

  it('keeps the submitted url through the post-submit blur', () => {
    let state = browserPanelChromeReducer(initialBrowserPanelChromeState(), { type: 'address-changed', value: 'example.com' })
    state = browserPanelChromeReducer(state, { type: 'address-submitted', url: 'https://example.com/' })
    state = browserPanelChromeReducer(state, { type: 'address-blurred' })
    expect(state.addressDraft).toBe('https://example.com/')
  })

  it('clears a blocked-url notice and returns to the page view on submit', () => {
    let state = browserPanelChromeReducer(initialBrowserPanelChromeState(), { type: 'host-state', state: hostState({ blockedUrl: 'file:///x' }) })
    state = browserPanelChromeReducer(state, { type: 'view-changed', view: 'history' })
    expect(state.blockedUrl).toBe('file:///x')
    state = browserPanelChromeReducer(state, { type: 'address-submitted', url: 'https://example.com/' })
    expect(state.blockedUrl).toBe('')
    expect(state.view).toBe('page')
  })
})

describe('submitBrowserAddress', () => {
  function withDraft(addressDraft: string): BrowserPanelChromeState {
    return { ...initialBrowserPanelChromeState(), addressDraft }
  }

  it('resolves URL-shaped drafts to direct navigation', () => {
    expect(submitBrowserAddress(withDraft('example.com'))).toEqual({ kind: 'url', url: 'https://example.com/' })
  })

  it('resolves phrases to the search engine', () => {
    expect(submitBrowserAddress(withDraft('poutine history'))?.kind).toBe('search')
    expect(submitBrowserAddress(withDraft('cats'), 'https://x.example/?q={query}'))
      .toEqual({ kind: 'search', url: 'https://x.example/?q=cats' })
  })

  it('returns null for an empty draft', () => {
    expect(submitBrowserAddress(withDraft('  '))).toBeNull()
  })
})

describe('browserViewShouldBeVisible', () => {
  const base = { available: true, historyOpen: false, overlayOpen: false, url: 'https://example.com/', blockedUrl: '' }

  it('is visible when a page is loaded and nothing else is covering it', () => {
    expect(browserViewShouldBeVisible(base)).toBe(true)
  })

  it('hides while a native overlay (palette, menu, modal, popover) is open', () => {
    expect(browserViewShouldBeVisible({ ...base, overlayOpen: true })).toBe(false)
  })

  it('hides while the History view replaces the page', () => {
    expect(browserViewShouldBeVisible({ ...base, historyOpen: true })).toBe(false)
  })

  it('hides so the blocked-url notice is not covered by the always-on-top view', () => {
    expect(browserViewShouldBeVisible({ ...base, blockedUrl: 'mailto:someone@example.com' })).toBe(false)
  })

  it('hides so the empty-state notice is not covered when there is no url yet', () => {
    expect(browserViewShouldBeVisible({ ...base, url: '' })).toBe(false)
  })

  it('stays hidden when the browser is unavailable on this platform', () => {
    expect(browserViewShouldBeVisible({ ...base, available: false })).toBe(false)
  })
})
