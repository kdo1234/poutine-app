import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { poutineElectronLogger } from './logger'
import { VaultRootTrust } from './vaultRootTrust'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const dirs: string[] = []
function tempFile() {
  const dir = temp.make('poutine-vault-trust-')
  dirs.push(dir)
  return join(dir, 'trusted-vault-roots.json')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('VaultRootTrust', () => {
  it('starts empty, writes nothing until a grant, and persists chooser grants across launches', () => {
    const filePath = tempFile()
    const first = new VaultRootTrust({ filePath })
    expect(first.has('/Users/example/Vault')).toBe(false)
    expect(existsSync(filePath)).toBe(false)
    first.grant('/Users/example/Chosen')
    const second = new VaultRootTrust({ filePath })
    expect(second.has('/Users/example/Chosen')).toBe(true)
    expect(second.has('/')).toBe(false)
    expect(JSON.parse(readFileSync(filePath, 'utf8')).roots).toEqual(['/Users/example/Chosen'])
  })

  it('keeps session grants out of the persisted store and trusts nothing from a corrupt store', () => {
    const filePath = tempFile()
    const trust = new VaultRootTrust({ filePath })
    trust.grantForSession('/Users/example/Known')
    expect(trust.has('/Users/example/Known')).toBe(true)
    expect(new VaultRootTrust({ filePath }).has('/Users/example/Known')).toBe(false)
    writeFileSync(filePath, '{nope')
    expect(new VaultRootTrust({ filePath }).has('/')).toBe(false)
    expect(trust.has('')).toBe(false)
  })

  it('logs an unreadable trust store and trusts nothing extra; a missing store does not log', () => {
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      const missing = tempFile()
      expect(new VaultRootTrust({ filePath: missing }).has('/')).toBe(false)
      expect(logged.mock.calls.map((call) => call[0])).not.toContain('vault.trust_store_unreadable')
      const filePath = tempFile()
      writeFileSync(filePath, '{nope')
      expect(new VaultRootTrust({ filePath }).has('/Users/example/Chosen')).toBe(false)
      expect(logged.mock.calls.map((call) => call[0])).toContain('vault.trust_store_unreadable')
    } finally {
      logged.mockRestore()
    }
  })
})
