/**
 * Pure chrome state machine for the in-app browser panel
 * (docs/in-app-browser-design.md). The main-process host emits
 * BrowserPanelHostState snapshots; the reducer folds them into the chrome
 * state and keeps address-bar editing from being clobbered by page events.
 */
import type { BrowserPanelHostState } from '../platform/browserPanelTypes'
import { resolveBrowserAddressInput } from '../domain/browserAddress'

export type BrowserPanelChromeState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  faviconUrl: string
  blockedUrl: string
  /** Current address-bar text; mirrors url unless the user is editing. */
  addressDraft: string
  addressEditing: boolean
  view: 'page' | 'history'
}

export type BrowserPanelChromeEvent =
  | { type: 'host-state'; state: BrowserPanelHostState }
  | { type: 'address-changed'; value: string }
  | { type: 'address-focused' }
  | { type: 'address-blurred' }
  | { type: 'address-submitted'; url: string }
  | { type: 'view-changed'; view: 'page' | 'history' }

export function initialBrowserPanelChromeState(url = ''): BrowserPanelChromeState {
  return {
    url,
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    faviconUrl: '',
    blockedUrl: '',
    addressDraft: url,
    addressEditing: false,
    view: 'page',
  }
}

export function browserPanelChromeReducer(
  state: BrowserPanelChromeState,
  event: BrowserPanelChromeEvent,
): BrowserPanelChromeState {
  switch (event.type) {
    case 'host-state': {
      const next = event.state
      return {
        ...state,
        url: next.url,
        title: next.title,
        loading: next.loading,
        canGoBack: next.canGoBack,
        canGoForward: next.canGoForward,
        faviconUrl: next.faviconUrl,
        blockedUrl: next.blockedUrl ?? '',
        addressDraft: state.addressEditing ? state.addressDraft : next.url,
      }
    }
    case 'address-changed':
      return { ...state, addressDraft: event.value, addressEditing: true }
    case 'address-focused':
      return { ...state, addressEditing: true }
    case 'address-blurred':
      // No-op after a submit (submit already cleared editing); otherwise
      // abandon the draft and restore the current page url.
      return state.addressEditing ? { ...state, addressEditing: false, addressDraft: state.url } : state
    case 'address-submitted':
      return { ...state, addressEditing: false, addressDraft: event.url, blockedUrl: '', view: 'page' }
    case 'view-changed':
      return { ...state, view: event.view }
  }
}

/**
 * Resolves the current address draft to a navigation URL (URL vs search per
 * resolveBrowserAddressInput). Returns null when there is nothing to load.
 */
export function submitBrowserAddress(state: BrowserPanelChromeState, searchEngineUrl?: string) {
  return resolveBrowserAddressInput(state.addressDraft, searchEngineUrl)
}

/**
 * Whether the main-process WebContentsView should currently be shown over
 * the panel body. The native view always paints above every DOM overlay
 * (docs/in-app-browser-design.md), so it must be hidden whenever one is open
 * (`overlayOpen`, via nativeOverlayRegistry), whenever the History view
 * replaces the page, and whenever the panel body itself needs to show a
 * blocked-url or empty-state notice — those notices are DOM content that
 * would otherwise sit uselessly under the always-on-top view.
 */
export function browserViewShouldBeVisible(params: {
  available: boolean
  historyOpen: boolean
  overlayOpen: boolean
  url: string
  blockedUrl: string
}): boolean {
  return params.available
    && !params.historyOpen
    && !params.overlayOpen
    && !params.blockedUrl
    && Boolean(params.url)
}
