import { existsSync } from 'node:fs'
import { access, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage } from '../../src/domain/errors.ts'
import { removePathIfPresent, writeFileAtomic } from '../atomicWrite'
import { assertSafeSecretKey } from '../security'
import { SecretStoreError, type SecretStore } from '../secretStore'
import type { SecretOwner } from './darwin/secrets'

type SecretOptions = Parameters<SecretOwner['create']>[0]

/** Marks a secret file written because the OS store was unavailable. The rest of the file is the secret. */
export const plainSecretHeader = 'POUTINE-MODE-0600\n'

export function secureStorageWarningPath(dir: string): string {
  return join(dir, 'secure-storage-warning.txt')
}

/** The standing warning, when this profile has stored a secret without the OS store. */
export async function secureStorageStandingWarning(dir: string): Promise<string | null> {
  const path = secureStorageWarningPath(dir)
  if (!existsSync(path)) return null
  const text = (await readFile(path, 'utf8')).trim()
  return text.length > 0 ? text : null
}

/**
 * The secrets of a desktop with no Keychain (SEC-4): the OS store through Electron safeStorage when
 * `encryptionAvailable` says it can be used, otherwise the same user-data file at mode 0600 plus the
 * standing `warning`. Windows (DPAPI) and Linux (a keyring) differ only in that probe and the warning.
 */
export function fileFallbackSecretOwner(config: {
  warning: string
  encryptionAvailable: (safeStorage: SecretOptions['safeStorage']) => Promise<boolean>
}): SecretOwner {
  return {
    available: true,
    create(options) {
      const pathFor = (name: string) => join(options.dir(), `${assertSafeSecretKey(name)}.secret`)
      const warningPath = () => secureStorageWarningPath(options.dir())

      const store: SecretStore = {
        async has(name) {
          try {
            await access(pathFor(name))
          } catch {
            // best-effort: a missing secret file is not stored
            return false
          }
          return true
        },

        async get(name) {
          const path = pathFor(name)
          if (!existsSync(path)) return null
          const encoded = await readFile(path, 'utf8')
          if (encoded.startsWith(plainSecretHeader)) return encoded.slice(plainSecretHeader.length)
          try {
            const decrypted = await options.safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
            return decrypted.result
          } catch (error) {
            throw new SecretStoreError(
              'decrypt-failed',
              `Stored secret could not be decrypted (${errorMessage(error)}). Re-enter it in Settings.`,
            )
          }
        },

        async set(name, value) {
          const path = pathFor(name)
          if (await config.encryptionAvailable(options.safeStorage)) {
            const encrypted = await options.safeStorage.encryptStringAsync(value)
            await writeFileAtomic(path, encrypted.toString('base64'), { mode: 0o600 })
            await removePathIfPresent(warningPath())
            return
          }
          await writeFileAtomic(path, `${plainSecretHeader}${value}`, { mode: 0o600 })
          await writeFileAtomic(warningPath(), `${config.warning}\n`, { mode: 0o600 })
        },

        async delete(name) {
          await removePathIfPresent(pathFor(name))
        },

        async names(prefix) {
          let files: string[]
          try {
            files = await readdir(options.dir())
          } catch {
            // best-effort: a secret directory that is not there has no names
            return []
          }
          return files
            .filter((file) => file.endsWith('.secret'))
            .map((file) => file.slice(0, -'.secret'.length))
            .filter((name) => name.startsWith(prefix))
        },
      }
      return store
    },
  }
}
