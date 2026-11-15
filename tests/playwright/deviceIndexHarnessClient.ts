import type { Page } from '@playwright/test'

/**
 * The page side of the browser harness's device index (READ-6): the dev server's
 * `/__poutine-index/<session>/` endpoint (tests/support/deviceIndexDevServer.ts) holds the page's
 * index; the page hands it the vault's files and every write, and reads through the app's own
 * scheme fetch port (src/services/readModel/client/schemeFetchTransport.ts) — the protocol the
 * iOS owner's `poutine-index:` scheme speaks. Installed before a harness's init script, which
 * uses `window.__poutineDeviceIndex`.
 */
export type DeviceIndexHarnessClient = {
  base: string
  /** One platform call, in order with every earlier one (a write is indexed before a later `indexed` answers). */
  call<T = unknown>(action: string, body: Record<string, unknown>): Promise<T>
  vault(root: string, files: Record<string, string>): Promise<unknown>
  changed(root: string, path: string, content: string | null): Promise<unknown>
  subscribe(listener: (event: unknown) => void): () => void
  /** A port into the index, as `openIndexServicePort` returns one. */
  openPort(): { postMessage(message: unknown): void; addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void; removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void; close(): void }
}

export async function installDeviceIndexHarnessClient(page: Page) {
  await page.addInitScript(() => {
    const session = `page-${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`
    const base = `/__poutine-index/${session}`
    let queue: Promise<unknown> = Promise.resolve()
    const post = async (action: string, body: Record<string, unknown>) => {
      const response = await fetch(`${base}/${action}`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(body) })
      return await response.json()
    }
    const listeners = new Set<(event: unknown) => void>()
    let source: EventSource | null = null
    const subscribe = (listener: (event: unknown) => void) => {
      listeners.add(listener)
      if (!source) {
        source = new EventSource(`${base}/events`)
        source.onmessage = (message) => {
          const event = JSON.parse(String(message.data)) as unknown
          for (const each of [...listeners]) each(event)
        }
      }
      return () => { listeners.delete(listener) }
    }
    // The app's own module (the dev server serves it): the same port a web view uses.
    const transportModule = '/src/services/readModel/client/schemeFetchTransport.ts'
    const openPort = () => {
      type Listener = (event: { data: unknown }) => void
      const portListeners = new Set<Listener>()
      const early: unknown[] = []
      let real: { postMessage(message: unknown): void; addEventListener(type: 'message', listener: Listener): void; removeEventListener(type: 'message', listener: Listener): void; close(): void } | null = null
      let closed = false
      void import(/* @vite-ignore */ transportModule).then((module: { createSchemeFetchPort: (options: { baseUrl: string; subscribe: typeof subscribe }) => NonNullable<typeof real> }) => {
        if (closed) return
        real = module.createSchemeFetchPort({ baseUrl: base, subscribe })
        for (const listener of portListeners) real.addEventListener('message', listener)
        for (const message of early.splice(0)) real.postMessage(message)
      })
      return {
        postMessage(message: unknown) { if (real) real.postMessage(message); else early.push(message) },
        addEventListener(_type: 'message', listener: Listener) { portListeners.add(listener); real?.addEventListener('message', listener) },
        removeEventListener(_type: 'message', listener: Listener) { portListeners.delete(listener); real?.removeEventListener('message', listener) },
        close() { closed = true; real?.close() },
      }
    }
    const client = {
      base,
      call: (action: string, body: Record<string, unknown>) => {
        const next = queue.then(() => post(action, body))
        queue = next.catch(() => undefined)
        return next
      },
      vault: (root: string, files: Record<string, string>) => client.call('vault', { root, files }),
      changed: (root: string, path: string, content: string | null) => client.call('changed', { root, path, content }),
      subscribe,
      openPort,
    }
    Object.defineProperty(window, '__poutineDeviceIndex', { configurable: true, value: client })
    window.addEventListener('pagehide', () => { navigator.sendBeacon?.(`${base}/close`, '{}') })
  })
}
