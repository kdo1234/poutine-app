import { describe, expect, it, vi } from 'vitest'
import { registerBrowserIpc, type BrowserIpcDeps } from './browserIpc'
import type { BrowserHost } from './browserHost'

function registerWith(overrides: Partial<BrowserIpcDeps>) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  registerBrowserIpc({ handle: (channel: string, handler: (...args: never[]) => unknown) => { handlers.set(channel, handler as never) } } as never, {
    hostFromEvent: () => null,
    allHosts: () => [],
    readSettings: async () => ({}),
    searchHistory: async () => [],
    clearHistory: async () => undefined,
    clearSessionData: async () => undefined,
    sessionIdForEvent: () => '',
    vaultPathForSession: () => '',
    clipToVault: async () => ({}),
    ...overrides,
  })
  return handlers
}

describe('browser:history-clear', () => {
  it('clears the history and session data, then reloads the open pages of every window', async () => {
    const order: string[] = []
    const hosts = [1, 2].map((id) => ({ reloadAll: vi.fn(() => { order.push(`reload${id}`) }) }))
    const handlers = registerWith({
      allHosts: () => hosts as unknown as BrowserHost[],
      clearHistory: async () => { order.push('history') },
      clearSessionData: async () => { order.push('session') },
    })
    expect(await handlers.get('browser:history-clear')?.({})).toEqual({ ok: true })
    expect(order).toEqual(['history', 'session', 'reload1', 'reload2'])
  })
})

describe('browser:clip', () => {
  it('sends the re-clip result on to the window', async () => {
    const host = { clip: async () => ({ title: 'T', url: 'https://example.com/', excerpt: '', pageHtml: '' }) }
    const handlers = registerWith({
      hostFromEvent: () => host as unknown as BrowserHost,
      clipToVault: async () => ({ sourceId: 'source_1', noteId: 'note_1', reclipped: true }),
    })
    expect(await handlers.get('browser:clip')?.({}, 'browser:1', undefined)).toEqual({ ok: true, sourceId: 'source_1', noteId: 'note_1', reclipped: true })
  })
})
