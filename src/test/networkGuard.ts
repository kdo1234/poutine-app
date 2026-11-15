import { afterEach } from 'vitest'

/**
 * AI10: no test reaches the network by accident. setup.ts (the DOM projects) replaces `fetch`
 * with one that throws `Unmocked network call: <url>`, so an unmocked model call can never
 * reach the Mac's live Ollama and give a nondeterministic answer. A test that needs `fetch`
 * stubs it (`vi.stubGlobal('fetch', …)` or `vi.spyOn(globalThis, 'fetch')`); a live test
 * calls `allowLiveNetwork()`, which works only with POUTINE_LIVE=1. Two things pass through
 * to the real fetch because they are not the network: `data:` and `blob:` URLs, and the
 * loopback origin of a mock server the test itself started (`allowTestServer`, called by the
 * mock tracker servers' `listenOnLoopback`); Ollama's port stays blocked. Every other call is
 * recorded. Installing the guard on `globalThis` also stubs the two bundled-doc paths
 * (useDocsLoader catches a failed fetch on purpose) and fails the test afterwards if any
 * unmocked call remains, so a caller that catches the throw no longer hides it.
 */

type GuardedFetchStub = {
  matches: (url: string) => boolean
  respond: (url: string, init: RequestInit | undefined) => Response | Promise<Response>
}

let realFetch: typeof fetch | undefined
const testServerOrigins = new Set<string>()
const unmockedCalls: string[] = []
const guardedFetchStubs: GuardedFetchStub[] = []

/** Answers a URL the guard would have thrown for. The call is stubbed, so it is not recorded. */
function stubGuardedFetch(
  matches: (url: string) => boolean,
  respond: GuardedFetchStub['respond'],
): () => void {
  const stub: GuardedFetchStub = { matches, respond }
  guardedFetchStubs.push(stub)
  return () => {
    const index = guardedFetchStubs.indexOf(stub)
    if (index >= 0) guardedFetchStubs.splice(index, 1)
  }
}

/** The unmocked calls since the last take, then clears them. */
export function takeUnmockedNetworkCalls(): string[] {
  return unmockedCalls.splice(0)
}

/** Fails when a caller caught the guard's throw, or nobody asserted it. */
export function assertNoUnmockedNetworkCalls(): void {
  const calls = takeUnmockedNetworkCalls()
  if (calls.length === 0) return
  throw new Error(`Unmocked network call: ${calls.join(', ')}. The throw was swallowed or left unasserted. Stub fetch with vi.stubGlobal('fetch', …), or call allowLiveNetwork() in a live test.`)
}

/** Lets fetch reach a loopback server the test started, until the returned function runs. */
export function allowTestServer(origin: string): () => void {
  const { origin: normalized } = new URL(origin)
  testServerOrigins.add(normalized)
  return () => testServerOrigins.delete(normalized)
}

function passesThrough(url: string): boolean {
  if (/^(?:data|blob):/u.test(url)) return true
  try {
    return testServerOrigins.has(new URL(url).origin)
  } catch {
    return false
  }
}

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input && typeof input === 'object' && 'url' in input && typeof input.url === 'string') return input.url
  return String(input)
}

/** The guard `fetch`: throws, except for the pass-throughs and the stubs above. */
export function unmockedFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const url = requestUrl(input)
  if (realFetch && passesThrough(url)) return realFetch(input as RequestInfo | URL, init)
  const stub = guardedFetchStubs.find((entry) => entry.matches(url))
  if (stub) return Promise.resolve().then(() => stub.respond(url, init))
  unmockedCalls.push(url)
  throw new Error(`Unmocked network call: ${url}. Stub fetch with vi.stubGlobal('fetch', …), or call allowLiveNetwork() in a live test.`)
}

let guardHooksInstalled = false

/** The bundled-doc paths useDocsLoader catches, plus the afterEach that fails a swallowed call. */
function installGuardHooks(): void {
  if (guardHooksInstalled) return
  guardHooksInstalled = true
  stubGuardedFetch(
    (url) => url === '/docs/user-guide.md' || url === '/docs/technical-guide.md',
    () => {
      throw new Error('Bundled docs are not served in tests')
    },
  )
  afterEach(() => {
    assertNoUnmockedNetworkCalls()
  })
}

/** Installs the guard on globalThis (and the DOM window when it has its own fetch). */
export function installNetworkGuard(target: { fetch?: unknown } = globalThis): void {
  if (target.fetch !== unmockedFetch) realFetch ??= target.fetch as typeof fetch | undefined
  target.fetch = unmockedFetch
  const view = (globalThis as { window?: { fetch?: unknown } }).window
  if (target === globalThis && view && view !== globalThis && view.fetch !== unmockedFetch) view.fetch = unmockedFetch
  if (target === globalThis) installGuardHooks()
}

/** Restores the real fetch for a live test; refuses unless POUTINE_LIVE=1. */
export function allowLiveNetwork(env: NodeJS.ProcessEnv = process.env, target: { fetch?: unknown } = globalThis): void {
  if (env.POUTINE_LIVE !== '1') throw new Error('allowLiveNetwork() needs POUTINE_LIVE=1: tests reach the network only when a live run opts in.')
  if (target.fetch === unmockedFetch && realFetch) target.fetch = realFetch
}
