import { describe, expect, it } from 'vitest'
import { vaultEventRecipients } from './vaultEventRecipients'
import { VaultMountRegistry } from './vaultMountRegistry'

describe('vaultEventRecipients (SEC-1)', () => {
  const windows = [{ webContentsId: 1 }, { webContentsId: 2 }, { webContentsId: 3 }]

  it('sends a vault event only to the windows that opened that vault', () => {
    const access = new VaultMountRegistry()
    access.mount('/vaults/A', 1)
    access.mount('/vaults/A/', 3)
    access.mount('/vaults/B', 2)
    expect(vaultEventRecipients(windows, '/vaults/A', access).map((win) => win.webContentsId)).toEqual([1, 3])
    expect(vaultEventRecipients(windows, '/vaults/B', access).map((win) => win.webContentsId)).toEqual([2])
    expect(vaultEventRecipients(windows, '/vaults/C', access)).toEqual([])
    // An untagged repo event names no vault: no window.
    expect(vaultEventRecipients(windows, '', access)).toEqual([])
    access.unmountSubscriber(1)
    expect(vaultEventRecipients(windows, '/vaults/A', access).map((win) => win.webContentsId)).toEqual([3])
  })

  it('sends a device-level event (no vault) to every window', () => {
    expect(vaultEventRecipients(windows, null, new VaultMountRegistry())).toEqual(windows)
  })
})
