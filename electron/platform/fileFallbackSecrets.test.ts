import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fileFallbackSecretOwner, plainSecretHeader, secureStorageStandingWarning } from './fileFallbackSecrets'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function storeFor(encryptionAvailable: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'poutine-secrets-'))
  dirs.push(dir)
  const safeStorage = {
    isAsyncEncryptionAvailable: () => Promise.resolve(encryptionAvailable),
    encryptStringAsync: (value: string) => Promise.resolve(Buffer.from(`enc:${value}`)),
    decryptStringAsync: (buffer: Buffer) => Promise.resolve({ result: buffer.toString().replace(/^enc:/u, ''), shouldReEncrypt: false }),
    getSelectedStorageBackend: () => 'unknown',
  }
  const owner = fileFallbackSecretOwner({ warning: 'no OS store', encryptionAvailable: (s) => s.isAsyncEncryptionAvailable() })
  return { dir, store: owner.create({ dir: () => dir, safeStorage } as unknown as Parameters<typeof owner.create>[0]) }
}

describe('fileFallbackSecretOwner', () => {
  it('stores an encrypted secret when the OS store works, and no warning', async () => {
    const { dir, store } = storeFor(true)
    await store.set('token', 'value')
    expect(readFileSync(join(dir, 'token.secret'), 'utf8')).not.toContain('value')
    expect(await store.get('token')).toBe('value')
    expect(await secureStorageStandingWarning(dir)).toBeNull()
  })

  it('writes the plain 0600 file and the standing warning when it does not', async () => {
    const { dir, store } = storeFor(false)
    await store.set('token', 'value')
    expect(readFileSync(join(dir, 'token.secret'), 'utf8')).toBe(`${plainSecretHeader}value`)
    expect(await secureStorageStandingWarning(dir)).toBe('no OS store')
    expect(await store.get('token')).toBe('value')
  })

  it('lists, finds and deletes names by prefix', async () => {
    const { store } = storeFor(false)
    await store.set('a-one', '1')
    await store.set('b-two', '2')
    expect(await store.names('a-')).toEqual(['a-one'])
    expect(await store.has('b-two')).toBe(true)
    await store.delete('b-two')
    expect(await store.has('b-two')).toBe(false)
    expect(await store.get('b-two')).toBeNull()
  })
})
