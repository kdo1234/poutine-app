import { describe, expect, it, vi } from 'vitest'
import { registerIndexServiceIpc, type IndexServiceIpcDeps } from './indexServiceIpc'

function registrar() {
  const handlers = new Map<string, (event: { sender: { id: number } }, root: string) => Promise<unknown>>()
  return {
    handlers,
    handle(channel: string, handler: (event: { sender: { id: number } }, root: string) => Promise<unknown>) {
      handlers.set(channel, handler)
    },
  }
}

function deps(overrides: Partial<IndexServiceIpcDeps> = {}): IndexServiceIpcDeps {
  return {
    connect: () => { throw new Error('not used') },
    assertTrustedVaultRoot: async (root) => String(root),
    vaultReady: async () => ({ ok: true, vaultId: 'vault_stamped', readErrors: [] }),
    grantVault: vi.fn(async () => undefined),
    assertSenderVaultRoot: async (_senderId, root) => String(root),
    indexed: async () => null,
    rebuild: vi.fn(async () => ({ vaultId: 'vault_stamped', indexVersion: 4, changed: 2 })),
    ...overrides,
  }
}

describe('index service IPC', () => {
  it('grants the rebuilt vault id to the window that asked', async () => {
    const bus = registrar()
    const grantVault = vi.fn(async () => undefined)
    const rebuild = vi.fn(async () => ({ vaultId: 'vault_stamped', indexVersion: 4, changed: 2 }))
    registerIndexServiceIpc(bus as never, deps({ grantVault, rebuild }))
    const rebuilt = await bus.handlers.get('index-service:rebuildVault')?.({ sender: { id: 7 } }, 'C:\\Vaults\\Work')
    expect(rebuilt).toMatchObject({ vaultId: 'vault_stamped' })
    expect(rebuild).toHaveBeenCalledWith('C:\\Vaults\\Work')
    expect(grantVault).toHaveBeenCalledWith(7, 'C:\\Vaults\\Work', 'vault_stamped')
  })

  it('does not grant when the rebuild returns nothing or throws', async () => {
    const empty = registrar()
    const grantEmpty = vi.fn(async () => undefined)
    registerIndexServiceIpc(empty as never, deps({ grantVault: grantEmpty, rebuild: vi.fn(async () => null) }))
    await expect(empty.handlers.get('index-service:rebuildVault')?.({ sender: { id: 7 } }, '/vault')).resolves.toBeNull()
    expect(grantEmpty).not.toHaveBeenCalled()

    const failing = registrar()
    const grantFailing = vi.fn(async () => undefined)
    registerIndexServiceIpc(failing as never, deps({ grantVault: grantFailing, rebuild: vi.fn(async () => { throw new Error('The search index could not be rebuilt.') }) }))
    await expect(failing.handlers.get('index-service:rebuildVault')?.({ sender: { id: 7 } }, '/vault')).rejects.toThrow(/could not be rebuilt/u)
    expect(grantFailing).not.toHaveBeenCalled()
  })
})
