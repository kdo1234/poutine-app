import { resolve } from 'node:path'
import { canonicalVaultRoot } from '../src/domain/vaultEventRouting'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { registerLanSyncIpc, type LanSyncIpcDeps } from './lanSyncIpc'
import { lanSyncIpcChannels } from '../src/platform/lanSyncIpcChannels'

/** Channel names passed to `ipc.handle` or `ipcMain.handle` in a main-process source file. */
function registeredChannels(source: string): string[] {
  return [...source.matchAll(/\bipc(?:Main)?\.(?:handle|on)\(\s*'([^']+)'/g)].flatMap((match) => {
    const channel = match[1]
    return channel === undefined ? [] : [channel]
  })
}

describe('registerLanSyncIpc stays on the lan channel table', () => {
  it('registers every app:lanSync channel and main registers none (SEC-1)', () => {
    const lan = readFileSync('electron/lanSyncIpc.ts', 'utf8')
    const main = readFileSync('electron/main.ts', 'utf8')
    const registered = registeredChannels(lan)
    const keys = Object.keys(lanSyncIpcChannels)
    expect(keys.filter((key) => !key.startsWith('app:lanSync'))).toEqual([])
    expect([...registered].sort()).toEqual([...keys].sort())
    expect(registeredChannels(main).filter((channel) => channel.startsWith('app:lanSync'))).toEqual([])
    // The renderer completion listener is not a lan handler.
    expect(main.includes("ipcMain.on('app:flush-unsaved-data-complete'")).toBe(true)
  })
})

describe('app:lanSyncCommand advertise failure', () => {
  async function runAdvertise(reply: Record<string, unknown>) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const pendingCommands = new Map<string, (event: never) => void>()
    const deps = {
      assertSenderVaultRoot: vi.fn(async (_id: number, root: string) => root),
      fillStoredRemoteSyncToken: vi.fn(async (command: unknown) => command),
      repos: { repoForWindow: () => undefined },
      pendingCommands,
      pairingWaiters: new Map(),
      sendLanSyncCommand: vi.fn((command: { id: string }) => queueMicrotask(() => pendingCommands.get(command.id)?.(reply as never))),
      syncSetUp: { isSetUp: () => false, noteCommand: () => undefined },
    }
    registerLanSyncIpc({ handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => undefined } as never, deps as never)
    return handlers.get('app:lanSyncCommand')?.({ sender: { id: 1 } }, { id: 'c1', command: 'advertise' })
  }

  it('returns the helper error class as a result, because Electron IPC drops Error properties', async () => {
    await expect(runAdvertise({ kind: 'error', message: 'Cannot advertise', errorClass: 'pairing' }))
      .resolves.toEqual({ ok: false, errorClass: 'pairing', message: 'Cannot advertise' })
  })

  it('returns a failure with no class when the helper states none', async () => {
    await expect(runAdvertise({ kind: 'error', message: 'Cannot advertise' })).resolves.toEqual({ ok: false, message: 'Cannot advertise' })
  })
})

describe('app:lanSyncForgetRepo (L2321)', () => {
  function registered(trusted: (root: unknown) => Promise<string>) {
    const handlers = new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>()
    const requestLanSyncResponse = vi.fn(async () => true)
    const deps = { assertTrustedVaultRoot: trusted, requestLanSyncResponse } as unknown as LanSyncIpcDeps
    registerLanSyncIpc({ handle: (channel: string, handler: never) => { handlers.set(channel, handler) } } as never, deps)
    return { forget: (root: string) => handlers.get('app:lanSyncForgetRepo')?.({}, root as never), requestLanSyncResponse }
  }

  it('asks the helper to forget a trusted vault root: unmount plus VaultIdentity.forget', async () => {
    const { forget, requestLanSyncResponse } = registered(async (root) => String(root))
    await expect(forget('/vaults/Home')).resolves.toEqual({ ok: true })
    expect(requestLanSyncResponse).toHaveBeenCalledWith('forget_repo', expect.any(Function), expect.objectContaining({ fields: { repoPath: '/vaults/Home' } }))
    const match = (requestLanSyncResponse.mock.calls[0] as unknown as [string, (event: { kind: string }) => unknown])[1]
    expect(match({ kind: 'repo_forgotten' })).toEqual({ value: true })
    expect(match({ kind: 'progress' })).toBeUndefined()
  })

  it('accepts a vault path as this system writes it, a drive path on Windows', async () => {
    const { forget, requestLanSyncResponse } = registered(async (root) => String(root))
    const root = resolve('vaults', 'Home')
    await expect(forget(root)).resolves.toEqual({ ok: true })
    expect(requestLanSyncResponse).toHaveBeenCalledWith('forget_repo', expect.any(Function), expect.objectContaining({ fields: { repoPath: canonicalVaultRoot(root) } }))
    await expect(forget('vaults/Home')).rejects.toThrow('Vault path is not absolute.')
  })

  it('never names a file to delete under a path main does not trust', async () => {
    const { forget, requestLanSyncResponse } = registered(async () => { throw new Error('not trusted') })
    await expect(forget('/etc')).rejects.toThrow('not trusted')
    expect(requestLanSyncResponse).not.toHaveBeenCalled()
  })
})
