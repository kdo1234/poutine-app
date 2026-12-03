import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSecretStore, keychainAppName, keychainCommandLineSwitches, SecretStoreError, type SafeStorageLike } from './secretStore'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

function fakeSafeStorage(overrides: Partial<SafeStorageLike> = {}) {
  const storage = {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (plain: string) => Buffer.from(`enc:${plain}`, 'utf8')),
    decryptStringAsync: vi.fn(async (encrypted: Buffer) => {
      const text = encrypted.toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.')
      return { result: text.slice(4), shouldReEncrypt: false }
    }),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret' as const),
    // The synchronous APIs block the Electron main process on a Keychain
    // prompt; the store must never call them.
    encryptString: vi.fn(() => { throw new Error('sync encryptString must not be used') }),
    decryptString: vi.fn(() => { throw new Error('sync decryptString must not be used') }),
    isEncryptionAvailable: vi.fn(() => { throw new Error('sync isEncryptionAvailable must not be used') }),
    ...overrides,
  }
  return storage
}

let dir: string

beforeEach(() => {
  dir = temp.make('poutine-secret-store-')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('secret store', () => {
  it('encrypts and decrypts with the async safeStorage APIs only', async () => {
    const safeStorage = fakeSafeStorage()
    const store = createSecretStore({ safeStorage, dir: () => dir, platform: 'darwin' })
    await store.set('apiKey_anthropic', 'sk-ant-1')
    expect(readFileSync(join(dir, 'apiKey_anthropic.secret'), 'utf8')).not.toContain('sk-ant-1')
    // Written by temp + rename and owner-only (SC9); no temp is left beside it.
    if (process.platform !== 'win32') expect(statSync(join(dir, 'apiKey_anthropic.secret')).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir)).toEqual(['apiKey_anthropic.secret'])
    await expect(store.get('apiKey_anthropic')).resolves.toBe('sk-ant-1')
    await expect(store.has('apiKey_anthropic')).resolves.toBe(true)
    await store.delete('apiKey_anthropic')
    await expect(store.has('apiKey_anthropic')).resolves.toBe(false)
    await expect(store.get('apiKey_anthropic')).resolves.toBeNull()
    expect(safeStorage.encryptString).not.toHaveBeenCalled()
    expect(safeStorage.decryptString).not.toHaveBeenCalled()
    expect(safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
  })

  it('reports presence and lists names without touching the keychain', async () => {
    const safeStorage = fakeSafeStorage()
    writeFileSync(join(dir, 'apiKey_openai.secret'), Buffer.from('enc:x').toString('base64'))
    const store = createSecretStore({ safeStorage, dir: () => dir, platform: 'darwin' })
    await expect(store.has('apiKey_openai')).resolves.toBe(true)
    writeFileSync(join(dir, 'runMcp_docs.secret'), 'x')
    writeFileSync(join(dir, 'runMcp_notes.txt'), 'x')
    await expect(store.names('runMcp_')).resolves.toEqual(['runMcp_docs'])
    await expect(createSecretStore({ safeStorage, dir: () => join(dir, 'missing') }).names('')).resolves.toEqual([])
    expect(safeStorage.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
    expect(safeStorage.decryptStringAsync).not.toHaveBeenCalled()
  })

  it('refuses to store a secret with a clear error when encryption is unavailable', async () => {
    const safeStorage = fakeSafeStorage({ isAsyncEncryptionAvailable: vi.fn(async () => false) })
    const store = createSecretStore({ safeStorage, dir: () => dir, platform: 'darwin' })
    const error = await store.set('apiKey_anthropic', 'sk').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SecretStoreError)
    expect((error as SecretStoreError).code).toBe('unavailable')
    expect((error as Error).message).toMatch(/Keychain/i)
    await expect(store.has('apiKey_anthropic')).resolves.toBe(false)
  })

  it('refuses the plaintext-equivalent basic_text backend on Linux', async () => {
    const safeStorage = fakeSafeStorage({ getSelectedStorageBackend: vi.fn(() => 'basic_text' as const) })
    const store = createSecretStore({ safeStorage, dir: () => dir, platform: 'linux' })
    await expect(store.set('apiKey_anthropic', 'sk')).rejects.toMatchObject({ code: 'insecure-backend' })
    await expect(store.has('apiKey_anthropic')).resolves.toBe(false)
  })

  it('surfaces decrypt failures instead of reporting the secret as missing', async () => {
    writeFileSync(join(dir, 'apiKey_anthropic.secret'), Buffer.from('garbage').toString('base64'))
    const store = createSecretStore({ safeStorage: fakeSafeStorage(), dir: () => dir, platform: 'darwin' })
    await expect(store.get('apiKey_anthropic')).rejects.toMatchObject({ code: 'decrypt-failed' })
  })

  it('re-encrypts when safeStorage reports a rotated key', async () => {
    const safeStorage = fakeSafeStorage({
      decryptStringAsync: vi.fn(async () => ({ result: 'rotated-value', shouldReEncrypt: true })),
    })
    writeFileSync(join(dir, 'apiKey_openai.secret'), Buffer.from('old').toString('base64'))
    const store = createSecretStore({ safeStorage, dir: () => dir, platform: 'darwin' })
    await expect(store.get('apiKey_openai')).resolves.toBe('rotated-value')
    expect(safeStorage.encryptStringAsync).toHaveBeenCalledWith('rotated-value')
    expect(Buffer.from(readFileSync(join(dir, 'apiKey_openai.secret'), 'utf8'), 'base64').toString('utf8')).toBe('enc:rotated-value')
  })

  it('rejects unsafe secret names', async () => {
    const store = createSecretStore({ safeStorage: fakeSafeStorage(), dir: () => dir, platform: 'darwin' })
    await expect(store.set('../escape', 'x')).rejects.toThrow('Invalid secure storage key')
  })
})

describe('keychain app name', () => {
  it('keeps the real app name for normal dev and packaged runs; only temporary profiles get their own Keychain item', () => {
    expect(keychainAppName({ isTemporaryProfile: false })).toBe('Poutine')
    expect(keychainAppName({ isTemporaryProfile: true })).toBe('Poutine Dev')
  })

  it('only temporary profiles use the mock keychain, so none reads the real Keychain', () => {
    expect(keychainCommandLineSwitches({ isTemporaryProfile: true })).toEqual(['use-mock-keychain'])
    expect(keychainCommandLineSwitches({ isTemporaryProfile: false })).toEqual([])
  })
})
