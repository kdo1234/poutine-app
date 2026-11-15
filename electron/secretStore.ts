/**
 * App-local encrypted secret storage (provider API keys, remote
 * sync tokens). Ciphertext lives in `<userData>/<name>.secret`; the key comes
 * from Electron `safeStorage` (macOS Keychain / Windows DPAPI / libsecret).
 *
 * Only the ASYNC safeStorage APIs are used: the synchronous ones block the
 * Electron main process — every window and IPC — while macOS shows a Keychain
 * prompt. Availability is checked before encrypting, Linux's plaintext
 * `basic_text` backend is refused, and decrypt failures are surfaced as a
 * SecretStoreError instead of being reported as "no key".
 *
 * Secrets never cross into the renderer from here: callers are the named,
 * purpose-scoped IPC handlers in electron/secretIpc.ts.
 */
import { existsSync } from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCode, errorMessage } from '../src/domain/errors.ts'
import { removePathIfPresent, writeFileAtomic } from './atomicWrite'
import { logElectronError } from './logger'
import { assertSafeSecretKey } from './security'
import { hostPlatform } from './platform/host'

/**
 * App name to register with Electron before `ready`. On macOS safeStorage's
 * Keychain item is "<app name> Safe Storage". Normal runs — packaged or
 * `npm run dev` against the real profile — keep "Poutine" so already-saved
 * keys keep decrypting; only throwaway profiles (POUTINE_PROFILE_DIR /
 * --profile) get their own item ("Poutine Dev Safe Storage") and never read
 * or prompt for the real one.
 */
export function keychainAppName(profile: { isTemporaryProfile: boolean }): string {
  return profile.isTemporaryProfile ? 'Poutine Dev' : 'Poutine'
}

/**
 * Chromium switches to append before `ready`. A throwaway profile uses Chromium's mock keychain,
 * so it never reads or prompts for any Keychain item, whether or not dev:temp or a harness
 * already passed `--use-mock-keychain`. A normal profile keeps the real Keychain.
 */
export function keychainCommandLineSwitches(profile: { isTemporaryProfile: boolean }): string[] {
  return profile.isTemporaryProfile ? ['use-mock-keychain'] : []
}

// Structural slice of Electron's SafeStorage (an 'electron' type import would
// drag electron.d.ts into the renderer tsconfig via src/tests). The sync
// members are optional and deliberately never called.
export type SafeStorageLike = {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plainText: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
  getSelectedStorageBackend(): string
  encryptString?(plainText: string): Buffer
  decryptString?(encrypted: Buffer): string
  isEncryptionAvailable?(): boolean
}

export type SecretStoreErrorCode = 'unavailable' | 'insecure-backend' | 'decrypt-failed'

export class SecretStoreError extends Error {
  readonly code: SecretStoreErrorCode

  constructor(code: SecretStoreErrorCode, message: string) {
    super(message)
    this.name = 'SecretStoreError'
    this.code = code
  }
}

export type SecretStore = {
  has(name: string): Promise<boolean>
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  delete(name: string): Promise<void>
  /** The names of the saved secrets that start with `prefix`. */
  names(prefix: string): Promise<string[]>
}

export function createSecretStore(options: {
  safeStorage: SafeStorageLike
  dir: () => string
  platform?: NodeJS.Platform
}): SecretStore {
  const { safeStorage } = options
  const platform = options.platform ?? hostPlatform()
  const pathFor = (name: string) => join(options.dir(), `${assertSafeSecretKey(name)}.secret`)

  async function assertEncryptionUsable() {
    // best-effort: an encryption check that fails is unavailable, which the caller throws
    const available = await safeStorage.isAsyncEncryptionAvailable().catch(() => false)
    if (!available) {
      throw new SecretStoreError(
        'unavailable',
        platform === 'darwin'
          ? 'Secure storage is unavailable: Poutine could not use the macOS Keychain. Allow Keychain access for Poutine and try again.'
          : 'Secure storage is unavailable on this system, so the secret was not saved.',
      )
    }
    if (platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
      throw new SecretStoreError(
        'insecure-backend',
        'No system keyring (GNOME Keyring / KWallet) is available, so secrets would be stored without real encryption. Install or unlock a keyring and try again.',
      )
    }
  }

  async function encryptToFile(path: string, value: string) {
    const encrypted = await safeStorage.encryptStringAsync(value)
    // Temp + rename, owner-only (SC9): a torn write would lose the key as `decrypt-failed`.
    await writeFileAtomic(path, encrypted.toString('base64'), { mode: 0o600 })
  }

  return {
    async has(name) {
      const path = pathFor(name)
      try {
        await access(path)
      } catch {
        // best-effort: a secret file that cannot be accessed is not present
        return false
      }
      return true
    },

    async get(name) {
      const path = pathFor(name)
      if (!existsSync(path)) return null
      const encoded = await readFile(path, 'utf8')
      let decrypted: { result: string; shouldReEncrypt: boolean }
      try {
        decrypted = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
      } catch (error) {
        throw new SecretStoreError(
          'decrypt-failed',
          `Stored secret could not be decrypted (${errorMessage(error)}). Re-enter it in Settings.`,
        )
      }
      if (decrypted.shouldReEncrypt) {
        try {
          await encryptToFile(path, decrypted.result)
        } catch {
          // best-effort: the value is still usable; retry on the next read
        }
      }
      return decrypted.result
    },

    async set(name, value) {
      const path = pathFor(name)
      await assertEncryptionUsable()
      await encryptToFile(path, value)
    },

    async delete(name) {
      await removePathIfPresent(pathFor(name))
    },

    async names(prefix) {
      let files: string[]
      try {
        files = await readdir(options.dir())
      } catch (error) {
        if (errnoCode(error) !== 'ENOENT') logElectronError('secret_store.list_failed', error)
        return []
      }
      return files.filter((file) => file.endsWith('.secret')).map((file) => file.slice(0, -'.secret'.length)).filter((name) => name.startsWith(prefix))
    },
  }
}
