import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createIndexServiceHost, type IndexServiceHost } from '../../electron/indexServiceHost'
import { inProcessUtilityProcess } from '../../electron/testFixtures/indexServiceFixtures'
import { vaultKeyForRoot } from '../../electron/vaultIdentityOnDisk'
import { canonicalVaultRoot } from '../domain/vaultEventRouting'
import type { ServicePort } from '../../electron/indexService/indexService'
import type { IndexServiceCommand } from '../services/deviceIndex/protocol'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { IndexPortMessage, ServicePortLike } from '../services/readModel/client/indexWireProtocol'
import { resetDeviceIndexTransportForTests } from '../services/deviceIndexService'
import { createServicePortTransport, type ServicePortTransport } from '../services/readModel/client/servicePortTransport'
import type { ReadModelOpArgs, ReadModelOpName, ReadModelOpResult } from '../services/readModel/client/ops'
import type { VaultScope } from '../services/readModel/vaultScope'
import type { VaultIndexChange } from '../services/deviceIndex/vaultIndexFiles'

/**
 * The device index in app tests (READ-6): the desktop's own TypeScript service and host
 * (electron/indexService/, electron/indexServiceHost.ts) in-process on node:sqlite, indexing the
 * test vaults from their files on disk — the window reads it through the same read-model
 * transport and platform calls a desktop window or an iOS web view uses. One per test (every
 * test vault of the test registers with it, so a session read spans them in one database);
 * the test API reports its writes as queue changes (`queueChanged`), as the vault write queue
 * does.
 */

type RegisteredVault = { displayRoot: string; realRoot: string }

export type TestDeviceIndex = {
  /** The platform calls a window makes of its device index. */
  platform: Required<Pick<PlatformApi, 'openIndexServicePort' | 'indexServiceVaultReady' | 'indexServiceIndexed' | 'rebuildVaultInIndexService' | 'indexedCopyOriginal'>>
  register(vault: RegisteredVault): void
  /** Builds the vault now: its first build when the service does not hold it yet, else a rebuild. */
  build(root: string): Promise<void>
  /** A write of the vault's queue (`relativePath` vault-relative). */
  queueChanged(root: string, relativePath: string, event: 'change' | 'unlink'): void
  /** A sync's report of the paths it changed in the vault at `root` (vault-relative). */
  syncChanged(root: string, changes: readonly VaultIndexChange[]): Promise<void>
  /** A read of the index as a window makes it, once every write reported so far is indexed. */
  read<N extends ReadModelOpName>(op: N, args: ReadModelOpArgs<N>, scope: VaultScope): Promise<ReadModelOpResult<N>>
  host: IndexServiceHost
  /** Every command the host sent its service so far (`rebuild`, `apply`, ...), in order. */
  sent: readonly IndexServiceCommand[]
  /** Every message sent so far has been handled. */
  idle(): Promise<void>
  close(): Promise<void>
}

let current: TestDeviceIndex | null = null

/** The test's device index (started on first use). */
export function testDeviceIndex(): TestDeviceIndex {
  current ??= createTestDeviceIndex()
  return current
}

/** Lets a test's index finish applying writes before the next test opens another. */
export async function idleTestDeviceIndex(): Promise<void> {
  if (!current) return
  await current.idle()
}

/** Ends the test's device index (afterEach) and forgets the page's transport into it. */
export async function closeTestDeviceIndex() {
  const closing = current
  current = null
  resetDeviceIndexTransportForTests()
  await closing?.close()
}

/**
 * A device index of its own (the browser harness's dev server keeps one per page: tests/support/
 * deviceIndexDevServer.ts); `testDeviceIndex()` is the vitest test's one.
 */
export function createTestDeviceIndex(): TestDeviceIndex {
  const folder = mkdtempSync(join(tmpdir(), 'poutine-test-device-index-'))
  const vaults: RegisteredVault[] = []
  const sent: IndexServiceCommand[] = []
  const built = new Set<string>()
  const sameIndexRoot = (left: string, right: string) => canonicalVaultRoot(left) === canonicalVaultRoot(right)
  const realRoot = (root: string) => {
    const vault = vaults.find((entry) => sameIndexRoot(entry.displayRoot, root) || sameIndexRoot(entry.realRoot, root))
    return vault?.realRoot ?? root
  }
  const host = createIndexServiceHost({
    fork: () => inProcessUtilityProcess(sent),
    start: () => ({ type: 'start', folder }),
    vaultIdForRoot: vaultKeyForRoot,
    // The test vaults have no git history to diff: a vault the index records no commit for is rebuilt.
    changesSince: async () => ({ head: null, changes: null, pending: [] }),
    commitChanges: async () => ({ changes: null, pending: [] }),
    isVaultRoot: (root) => vaults.some((entry) => sameIndexRoot(entry.realRoot, root)),
    log: () => undefined,
  })
  let nextPort = 1
  let reader: ServicePortTransport | null = null
  // SEC-1: a port reads only the vaults it is bound to. As main binds a window's ports to the
  // vaults it mounted once each is ready, the test binds every port to each vault made ready.
  const portIds: string[] = []
  const readyVaults = new Set<string>()
  async function bindReady(vaultId: string) {
    if (readyVaults.has(vaultId)) return
    readyVaults.add(vaultId)
    await Promise.all(portIds.map((portId) => host.setPortVaults(portId, [...readyVaults])))
  }
  async function vaultReady(root: string) {
    const ready = await host.vaultReady(realRoot(root))
    if (ready.ok) await bindReady(ready.vaultId)
    return ready
  }

  function openIndexServicePort(): ServicePortLike {
    const toWindow = new Set<(event: { data: unknown }) => void>()
    const toService: Array<(message: unknown) => void> = []
    // Messages the window sends before the service has attached are queued, as a MessagePort does.
    const early: unknown[] = []
    let closed = false
    const servicePort: ServicePort = {
      postMessage(message: IndexPortMessage) {
        // Delivered asynchronously, as a MessagePort does.
        void Promise.resolve().then(() => {
          if (!closed) for (const listener of [...toWindow]) listener({ data: message })
        })
      },
      onMessage(listener) {
        toService.push(listener)
        for (const message of early.splice(0)) void Promise.resolve().then(() => { if (!closed) listener(message) })
      },
      close() { closed = true },
    }
    const portId = `test_port_${nextPort++}`
    portIds.push(portId)
    host.connectPort(portId, servicePort, [...readyVaults])
    return {
      postMessage(message) {
        void Promise.resolve().then(() => {
          if (closed) return
          if (toService.length === 0) early.push(message)
          for (const listener of toService) listener(message)
        })
      },
      addEventListener(_type, listener) { toWindow.add(listener) },
      removeEventListener(_type, listener) { toWindow.delete(listener) },
      close() { closed = true },
    }
  }

  return {
    platform: {
      openIndexServicePort,
      indexServiceVaultReady: vaultReady,
      indexServiceIndexed: (root) => host.indexed(realRoot(root)),
      rebuildVaultInIndexService: (root) => host.rebuild(realRoot(root)),
      indexedCopyOriginal: (vaultId, root) => host.copiedVaultOriginal(vaultId, realRoot(root)),
    },
    register(vault) {
      const entry = { displayRoot: vault.displayRoot.replace(/\/+$/u, ''), realRoot: vault.realRoot.replace(/\/+$/u, '') }
      if (!vaults.some((known) => known.realRoot === entry.realRoot)) vaults.push(entry)
    },
    async build(root) {
      const real = realRoot(root)
      if (built.has(real)) await host.rebuild(real)
      else await vaultReady(real)
      built.add(real)
    },
    queueChanged(root, relativePath, event) {
      host.queueChanged(realRoot(root), relativePath.replace(/^\/+/u, ''), event)
    },
    syncChanged: (root, changes) => host.syncChanged(realRoot(root), changes),
    async read(op, args, scope) {
      await host.idle()
      for (const vault of vaults) await bindReady(await vaultKeyForRoot(vault.realRoot))
      if (!reader) {
        reader = createServicePortTransport()
        reader.attachPort(openIndexServicePort())
      }
      return await reader.execute({ op, args, scope }) as never
    },
    host,
    sent,
    idle: () => host.idle(),
    async close() {
      reader?.dispose()
      await host.shutdown(500).catch(() => undefined)
      rmSync(folder, { recursive: true, force: true })
    },
  }
}
