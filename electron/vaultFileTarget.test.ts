import { itOnOs } from '../src/test/skipPolicy'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { vaultMountKey } from './vaultMountRegistry'
import { assertMountedVaultRoot, vaultFileTarget, vaultFileTargetForWindow, type VaultFileTargetRoots } from './vaultFileTarget'

const roots: VaultFileTargetRoots = {
  vaultRoots: ['/Users/example/Vaults/A', '/Users/example/Vaults/B', '/Users/example/Vaults/A/nested'],
  standaloneFolders: ['/Users/example/app/eval-configs/eval'],
  standaloneFiles: new Set(['/Users/example/Desktop/export.md']),
}

describe('vaultFileTarget (SEC-1, STORE-9)', () => {
  it('puts a vault file in its innermost vault queue', () => {
    expect(vaultFileTarget('/Users/example/Vaults/A/note/a.md', roots)).toEqual({ kind: 'vault', root: '/Users/example/Vaults/A' })
    expect(vaultFileTarget('/Users/example/Vaults/A/nested/note/a.md', roots)).toEqual({ kind: 'vault', root: '/Users/example/Vaults/A/nested' })
    expect(vaultFileTarget('/Users/example/Vaults/B/task/t.toml', roots)).toEqual({ kind: 'vault', root: '/Users/example/Vaults/B' })
  })

  it('never makes a vault root a file of its parent folder: no delete or move of a whole vault', () => {
    for (const path of ['/Users/example/Vaults/A', '/Users/example/Vaults/B/', '/Users/example/Vaults/A/nested']) {
      expect(() => vaultFileTarget(path, roots), path).toThrow(/vault folder itself/u)
    }
  })

  it('queues a granted standalone file in its own folder, and refuses any other path', () => {
    expect(vaultFileTarget('/Users/example/Desktop/export.md', roots)).toEqual({ kind: 'standalone', root: dirname(resolve('/Users/example/Desktop/export.md')) })
    expect(vaultFileTarget('/Users/example/app/eval-configs/eval/run.json', roots)).toEqual({ kind: 'standalone', root: dirname(resolve('/Users/example/app/eval-configs/eval/run.json')) })
    for (const path of ['/Users/example/Desktop/other.md', '/Users/example/Vaults', '/Users/example/app/eval-configs/eval']) {
      expect(() => vaultFileTarget(path, roots), path).toThrow(/not inside a vault/u)
    }
  })

  it('serves a vault file only to a window that mounted its vault; standalone files need no mount', () => {
    const mountedA = (root: string) => root === '/Users/example/Vaults/A'
    expect(vaultFileTargetForWindow('/Users/example/Vaults/A/note/a.md', roots, mountedA)).toEqual({ kind: 'vault', root: '/Users/example/Vaults/A' })
    expect(() => vaultFileTargetForWindow('/Users/example/Vaults/B/note/b.md', roots, mountedA)).toThrow(/has not mounted/u)
    // Mounting the outer vault does not reach a nested vault it holds.
    expect(() => vaultFileTargetForWindow('/Users/example/Vaults/A/nested/a.md', roots, mountedA)).toThrow(/has not mounted/u)
    expect(vaultFileTargetForWindow('/Users/example/Desktop/export.md', roots, () => false)).toEqual({ kind: 'standalone', root: dirname(resolve('/Users/example/Desktop/export.md')) })
  })

  itOnOs(['win32'], 'Windows only')('serves a file under either spelling of one mounted Windows vault and refuses a path outside it', () => {
    const back = 'C:\\Users\\example\\Documents\\Poutine'
    const forward = 'C:/Users/example/Documents/Poutine'
    const windowsRoots: VaultFileTargetRoots = {
      vaultRoots: [back, forward],
      standaloneFolders: [],
      standaloneFiles: new Set(),
    }
    const mounted = (root: string) => vaultMountKey(root) === vaultMountKey(forward)
    const file = `${forward}/settings/settings.yaml`
    const target = vaultFileTargetForWindow(file, windowsRoots, mounted)
    expect(target).toMatchObject({ kind: 'vault' })
    expect(vaultMountKey(target.root)).toBe(vaultMountKey(back))
    expect(vaultFileTargetForWindow(`${back}\\settings\\settings.yaml`, windowsRoots, mounted).kind).toBe('vault')
    expect(() => vaultFileTarget('D:\\elsewhere\\note.md', windowsRoots)).toThrow(/not inside a vault/u)
    expect(() => vaultFileTargetForWindow('D:\\elsewhere\\note.md', windowsRoots, () => true)).toThrow(/not inside a vault/u)
    expect(() => vaultFileTargetForWindow(file, windowsRoots, () => false)).toThrow(/has not mounted/u)
  })

  it('returns a trusted root only when that window has mounted it', async () => {
    const trusted = async (root: unknown) => {
      if (root !== '/vault') throw new Error('untrusted')
      return '/vault'
    }
    await expect(assertMountedVaultRoot('/vault', trusted, () => false)).rejects.toThrow(/has not mounted this vault/u)
    await expect(assertMountedVaultRoot('/vault', trusted, () => true)).resolves.toBe('/vault')
    await expect(assertMountedVaultRoot('/nope', trusted, () => true)).rejects.toThrow(/untrusted/u)
  })

  it('index, scheduler, and copied-vault handlers use the mounted-window check', () => {
    const main = readFileSync('electron/main.ts', 'utf8')
    const vault = readFileSync('electron/vaultIpc.ts', 'utf8')
    const scheduler = readFileSync('electron/schedulerIpc.ts', 'utf8')
    const index = readFileSync('electron/indexServiceIpc.ts', 'utf8')
    const handler = (source: string, channel: string, nextCall: string) => {
      const start = source.indexOf(`ipc.handle('${channel}'`)
      const next = source.indexOf(nextCall, start + 1)
      return source.slice(start, next === -1 ? undefined : next)
    }
    for (const channel of ['scheduler:acquireLease', 'scheduler:releaseLease']) {
      const body = handler(scheduler, channel, 'ipc.handle(')
      expect(body, channel).toMatch(/assertSenderVaultRoot\(event\.sender\.id/)
      expect(body, channel).not.toMatch(/assertTrustedVaultRoot\(/)
    }
    for (const channel of ['index-service:indexed', 'index-service:rebuildVault']) {
      const body = handler(index, channel, 'ipc.handle(')
      expect(body, channel).toMatch(/assertSenderVaultRoot\(event\.sender\.id/)
      expect(body, channel).not.toMatch(/assertTrustedVaultRoot\(/)
    }
    const copied = handler(vault, 'vault:indexedCopyOriginal', 'ipc.handle(')
    expect(copied, 'vault:indexedCopyOriginal').toMatch(/assertSenderVaultRoot\(event\.sender\.id/)
    expect(copied, 'vault:indexedCopyOriginal').not.toMatch(/assertTrustedVaultRoot\(/)
    const ready = handler(index, 'index-service:vaultReady', 'ipc.handle(')
    expect(ready).toMatch(/assertTrustedVaultRoot\(/)
    expect(ready).toMatch(/grantVault/)
    expect(main).toMatch(/return assertMountedVaultRoot\(root, assertTrustedVaultRoot/)
  })
})
