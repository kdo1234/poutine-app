/**
 * Which vault roots the renderer may read and write (main's
 * assertTrustedVaultRoot / assertTrustedFilePath).
 *
 * The vault registry (`vaults`, `lastActiveVaultId`) lives in app settings,
 * which the renderer can write, so a registry entry alone never grants trust.
 * A root is trusted when:
 *   - it came through a main-process flow: the native vault chooser or the
 *     create-vault flow. Those roots persist in a main-only file under
 *     userData (`trusted-vault-roots.json`) that no renderer file IPC can
 *     reach; or
 *   - it is a known vault that still carries its registered durable id in its
 *     own settings.yaml (electron/knownVaultTrust.ts) — granted for the
 *     session only.
 */
import { existsSync, readFileSync } from 'node:fs'
import { writeFileAtomicSync } from './atomicWrite'
import { resolveComparableRoot } from './vaultRelativePath'
import { compareCodePoints } from '../src/domain/compareCodePoints'
import { errnoCode } from '../src/domain/errors'
import { decodeJsonOrThrow, isPartialRecord } from '../src/domain/jsonDecode'
import { logElectronError } from './logger'

export const trustedVaultRootsFileName = 'trusted-vault-roots.json'

type StoredTrust = { version: 1; roots: string[] }

export type VaultRootTrustDeps = {
  /** Absolute path of the persisted store. */
  filePath: string
}

function parseStored(text: string): string[] {
  const parsed = decodeJsonOrThrow(text, isPartialRecord<StoredTrust>)
  return Array.isArray(parsed.roots) ? parsed.roots.filter((root): root is string => typeof root === 'string' && root.trim().length > 0) : []
}

export class VaultRootTrust {
  private readonly persisted = new Set<string>()
  private readonly session = new Set<string>()
  private loaded = false
  private readonly deps: VaultRootTrustDeps

  constructor(deps: VaultRootTrustDeps) {
    this.deps = deps
  }

  private load() {
    if (this.loaded) return
    this.loaded = true
    if (!existsSync(this.deps.filePath)) return
    try {
      for (const root of parseStored(readFileSync(this.deps.filePath, 'utf8'))) this.persisted.add(resolveComparableRoot(root))
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT') logElectronError('vault.trust_store_unreadable', error)
      // An unreadable store trusts nothing extra; the chooser re-grants.
    }
  }

  private save() {
    const text = `${JSON.stringify({ version: 1, roots: [...this.persisted].sort(compareCodePoints) } satisfies StoredTrust, null, 2)}\n`
    writeFileAtomicSync(this.deps.filePath, text, { mode: 0o600 })
  }

  has(root: string): boolean {
    if (!root?.trim()) return false
    this.load()
    const resolved = resolveComparableRoot(root)
    return this.persisted.has(resolved) || this.session.has(resolved)
  }

  /** A root from a main-process flow (chooser, create): trusted from now on, across launches. */
  grant(root: string | null | undefined) {
    if (!root?.trim()) return
    this.load()
    const resolved = resolveComparableRoot(root)
    if (this.persisted.has(resolved)) return
    this.persisted.add(resolved)
    this.save()
  }

  /** A root verified for this session only (a known vault carrying its registered id). */
  grantForSession(root: string | null | undefined) {
    if (root?.trim()) this.session.add(resolveComparableRoot(root))
  }

  roots(): string[] {
    this.load()
    return [...new Set([...this.persisted, ...this.session])]
  }
}
