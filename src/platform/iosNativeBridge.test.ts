import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { CommandDefinition } from './commandDefinition'
import { drainDeepLinks, initIOSNativeBridge, subscribePoutineNavigation } from './iosNativeBridge'
import { subscribePoutineDeepLink } from './poutineDeepLinkListeners'

const hardwareCommands: readonly CommandDefinition[] = [
  { id: 'new.task', label: 'New Task', section: 'New', accelerator: 'CommandOrControl+N' },
  { id: 'new.note', label: 'New Note', section: 'New', accelerator: 'CommandOrControl+Shift+N' },
  { id: 'navigate.search', label: 'Open Search', section: 'Navigate', accelerator: 'CommandOrControl+Shift+F' },
]

// The window's native link queue (WebLayerDeepLinkInbox), as PoutineCapture.takeDeepLinks
// answers it: every link queued, oldest first, once.
const nativeQueue: Array<{ url: string; path: string; query: string }> = []
let takeFailures = 0
let takes = 0

async function take() {
  takes += 1
  if (takeFailures > 0) {
    takeFailures -= 1
    throw new Error('"PoutineCapture" plugin is not implemented on ios')
  }
  return { links: nativeQueue.splice(0) }
}

/** Native queued a link for this window and signalled the page. */
async function nativeLink(url: string) {
  nativeQueue.push({ url, path: '', query: '' })
  window.dispatchEvent(new CustomEvent('poutineDeepLinkPending', { detail: {} }))
  await drainDeepLinks()
}

describe('iOS native bridge: deep links queued natively until the page takes them', () => {
  let unsubscribe: (() => void) | undefined

  beforeAll(async () => {
    // Finding: a cold launch queued nothing; the link was pushed into a page not listening yet
    // (the bridge started only after the vault boot, never when the boot failed). Now native
    // holds it and the page takes it when its bridge starts, before any boot.
    nativeQueue.push({ url: 'poutine://capture/pending', path: '/capture/pending', query: '' })
    await initIOSNativeBridge(take, { escapeKey: 'Escape', commands: hardwareCommands })
  })

  afterEach(() => {
    unsubscribe?.()
    unsubscribe = undefined
  })

  it('takes a link native queued before the page started, and delivers it to the first consumer', () => {
    expect(nativeQueue).toEqual([])
    const received: string[] = []
    unsubscribe = subscribePoutineNavigation((url) => received.push(url))
    expect(received).toEqual(['poutine://capture/pending'])
  })

  it('buffers a link taken before any web-layer consumer has subscribed', async () => {
    await nativeLink('poutine://tasks?filter=today')

    const received: string[] = []
    unsubscribe = subscribePoutineNavigation((url) => received.push(url))

    expect(received).toEqual(['poutine://tasks?filter=today'])
  })

  it('delivers buffered links in order and only once', async () => {
    await nativeLink('poutine://tasks?filter=today')
    await nativeLink('poutine://tasks?filter=urgent')

    const received: string[] = []
    unsubscribe = subscribePoutineNavigation((url) => received.push(url))
    unsubscribe()
    unsubscribe = undefined

    // A second, later subscriber must not see links already delivered.
    const receivedAgain: string[] = []
    unsubscribe = subscribePoutineNavigation((url) => receivedAgain.push(url))

    expect(received).toEqual(['poutine://tasks?filter=today', 'poutine://tasks?filter=urgent'])
    expect(receivedAgain).toEqual([])
  })

  it('delivers a link live once a consumer is already subscribed', async () => {
    const received: string[] = []
    unsubscribe = subscribePoutineNavigation((url) => received.push(url))

    await nativeLink('poutine://tasks?filter=urgent')

    expect(received).toEqual(['poutine://tasks?filter=urgent'])
  })

  it('retries a take the plugin could not answer yet, and loses no link', async () => {
    const received: string[] = []
    unsubscribe = subscribePoutineNavigation((url) => received.push(url))
    takeFailures = 2
    const before = takes
    await nativeLink('poutine://object/task_123')
    expect(takes - before).toBeGreaterThanOrEqual(3)
    expect(received).toEqual(['poutine://object/task_123'])
  })

  it('runs each hardware key command by id and does not synthesize a keypress', () => {
    const keys: string[] = []
    const commands: string[] = []
    const onKey = (event: Event) => keys.push((event as KeyboardEvent).key)
    const onCommand = (event: Event) => commands.push((event as CustomEvent<{ id: string }>).detail.id)
    document.addEventListener('keydown', onKey)
    window.addEventListener('poutine:app-command-request', onCommand)
    for (const command of ['new.task', 'new.note', 'navigate.search']) {
      window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command } }))
    }
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'save' } }))
    document.removeEventListener('keydown', onKey)
    window.removeEventListener('poutine:app-command-request', onCommand)
    expect(commands).toEqual(['new.task', 'new.note', 'navigate.search'])
    expect(keys).toEqual([])
  })

  it('still delivers Escape and confirm, which are not command ids', () => {
    const keys: string[] = []
    const commands: string[] = []
    const onKey = (event: Event) => keys.push((event as KeyboardEvent).key)
    const onCommand = (event: Event) => commands.push((event as CustomEvent<{ id: string }>).detail.id)
    document.addEventListener('keydown', onKey)
    window.addEventListener('poutine:app-command-request', onCommand)
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'escape' } }))
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'confirm' } }))
    document.removeEventListener('keydown', onKey)
    window.removeEventListener('poutine:app-command-request', onCommand)
    expect(commands).toEqual([])
    expect(keys).toEqual(['Escape', 'Enter'])
  })

  it('searches the vault for the selection when the edit menu\'s Search Vault sends its command, and for nothing when none is selected', () => {
    const requests: unknown[] = []
    const onCommand = (event: Event) => requests.push((event as CustomEvent).detail)
    window.addEventListener('poutine:app-command-request', onCommand)
    const input = document.createElement('input')
    input.value = 'plan the offsite'
    document.body.appendChild(input)
    input.focus()
    input.setSelectionRange(9, 16)
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'searchVaultSelection' } }))
    input.setSelectionRange(3, 3)
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'searchVaultSelection' } }))
    input.remove()
    window.removeEventListener('poutine:app-command-request', onCommand)
    expect(requests).toEqual([{ id: 'search.vault', text: 'offsite' }])
  })

  it('delivers Escape and confirm to the focused element, with Command on confirm', () => {
    const input = document.createElement('textarea')
    document.body.appendChild(input)
    input.focus()
    const seen: Array<{ key: string; metaKey: boolean; target: EventTarget | null }> = []
    input.addEventListener('keydown', (event) => {
      seen.push({ key: event.key, metaKey: event.metaKey, target: event.target })
    })
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'escape' } }))
    window.dispatchEvent(new CustomEvent('poutineKeyCommand', { detail: { command: 'confirm' } }))
    input.remove()
    expect(seen).toEqual([
      { key: 'Escape', metaKey: false, target: input },
      { key: 'Enter', metaKey: true, target: input },
    ])
  })

  it('delivers a taken link to in-page subscribers and does not emit a window event', async () => {
    const seen: string[] = []
    const stop = subscribePoutineDeepLink((url) => seen.push(url))
    const events: string[] = []
    const onNavigate = (event: Event) => events.push(event.type)
    window.addEventListener('poutineNavigate', onNavigate)
    unsubscribe = subscribePoutineNavigation(() => undefined)

    await nativeLink('poutine://capture/open')

    window.removeEventListener('poutineNavigate', onNavigate)
    stop()
    expect(seen).toEqual(['poutine://capture/open'])
    expect(events).toEqual([])
  })
})
