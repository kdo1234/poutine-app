/**
 * iOS native bridge: listens for window events the native shell dispatches
 * (keyboard commands and deep links) and routes them into the TS command
 * and navigation system. Foreground resume is `poutineAppForeground`; the
 * lock, location and speech listeners subscribe to that event themselves.
 *
 * Each iPad window (scene) has its own web view, and these events go only to the
 * window they concern (`SceneWebLayer` in SceneDelegate.swift): lifecycle events
 * to that scene, key commands to the key window's scene, a deep link to the
 * window that opened it, termination to every window once. Native evaluates
 * JavaScript that dispatches a window event. The names and details are:
 *   poutineKeyCommand — { command: commandId }
 *   poutineDeepLinkPending — {}
 *   poutineAppForeground — {}
 *   poutineAppCheckpoint — { reason }
 *
 * Deep links are never pushed into the page: native queues them per window
 * (`WebLayerDeepLinkInbox`) and the page takes them (`PoutineCapture.takeDeepLinks`)
 * as soon as this bridge starts — before the vault boots, so a link survives a
 * slow or failed boot — and at each `poutineDeepLinkPending` signal. A cold
 * launch's link arrives before the page has loaded, so a pushed event was lost.
 */

import { requestAppCommand } from './appCommandRequests'
import type { CommandDefinition } from './commandDefinition'
import { selectedTextForEvent } from '../domain/textSelection'
import { iosHardwareKeyCommandById } from './iosKeyCommands'
import { emitPoutineDeepLink } from './poutineDeepLinkListeners'

type PoutineNavigationConsumer = (url: string) => void
type DeepLinkPayload = { url: string; path: string; query: string }
export type TakeDeepLinks = () => Promise<{ links: DeepLinkPayload[] }>

// Links the page took before the app shell mounted and subscribed (App.tsx boots
// asynchronously, see src/main.tsx) wait here: whichever happens first (a link or the
// subscription) works.
let navigationConsumer: PoutineNavigationConsumer | null = null
let bufferedNavigationUrls: string[] = []
let takeDeepLinks: TakeDeepLinks | null = null
let draining: Promise<void> = Promise.resolve()
let bridgeStarted = false
// The DOM Escape name lives in src/app/keyboardMatch.ts (the escape-listener owner).
// Platform must not import app (platform-not-app, RAT-1), so the app entry passes it in.
let hardwareEscapeKey = ''
let hardwareKeyDefinitions: readonly CommandDefinition[] = []
/** The plugin may not be registered yet when the page starts (iPad): retry, then wait for the next signal. */
const takeRetryDelaysMs = [50, 150, 350, 750, 1500]

/** The web layer's one subscriber for poutine:// navigation links (Q1/LINKS). */
export function subscribePoutineNavigation(consumer: PoutineNavigationConsumer): () => void {
  navigationConsumer = consumer
  if (bufferedNavigationUrls.length > 0) {
    const queued = bufferedNavigationUrls
    bufferedNavigationUrls = []
    for (const url of queued) consumer(url)
  }
  return () => {
    if (navigationConsumer === consumer) navigationConsumer = null
  }
}

/** Takes every link native queued for this window, in order, once. */
export function drainDeepLinks(): Promise<void> {
  const take = takeDeepLinks
  if (!take) return Promise.resolve()
  draining = (async () => {
    await draining
    for (let attempt = 0; ; attempt += 1) {
      try {
        const { links } = await take()
        for (const link of links) handleDeepLink(link.url)
        return
      } catch {
        const delay = takeRetryDelaysMs[attempt]
        if (delay === undefined) return
        await new Promise<void>((resolve) => setTimeout(resolve, delay))
      }
    }
  })()
  return draining
}

/** Starts the bridge: called once, as the mobile page starts (before the vault boots). */
export function initIOSNativeBridge(take: TakeDeepLinks, keys?: { readonly escapeKey: string; readonly commands?: readonly CommandDefinition[] }) {
  takeDeepLinks = take
  if (keys?.escapeKey) hardwareEscapeKey = keys.escapeKey
  if (keys?.commands) hardwareKeyDefinitions = keys.commands
  if (bridgeStarted) return drainDeepLinks()
  bridgeStarted = true
  window.addEventListener('poutineKeyCommand', (e) => {
    const { command } = (e as CustomEvent<{ command: string }>).detail
    handleKeyCommand(command)
  })

  window.addEventListener('poutineDeepLinkPending', () => {
    void drainDeepLinks()
  })
  return drainDeepLinks()
}

/**
 * Dispatch on the focused control so the event bubbles through the React root.
 * An event fired on `document` never passes a handler on an element inside that root.
 */
function keyEventTarget(): HTMLElement {
  const active = document.activeElement
  if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement) return active
  return document.getElementById('root') ?? document.body
}

function dispatchKey(init: KeyboardEventInit) {
  keyEventTarget().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

/** A hardware key command runs its desktop command id. Escape and confirm are not commands. */
function handleKeyCommand(command: string) {
  const match = iosHardwareKeyCommandById(command, hardwareKeyDefinitions)
  if (match) {
    requestAppCommand(match.id)
    return
  }
  if (command === 'searchVaultSelection') {
    // The iOS edit menu's Search Vault (PoutineWebView): the page reads its own selection.
    const text = selectedTextForEvent(keyEventTarget())
    if (text) requestAppCommand({ id: 'search.vault', text })
    return
  }
  if (command === 'escape') {
    dispatchKey({ key: hardwareEscapeKey })
    return
  }
  if (command === 'confirm') {
    dispatchKey({ key: 'Enter', metaKey: true })
  }
}

function handleDeepLink(url: string) {
  emitPoutineDeepLink(url)
  if (navigationConsumer) navigationConsumer(url)
  else bufferedNavigationUrls.push(url)
}
