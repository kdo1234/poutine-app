import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import { poutineElectronLogger } from './logger'
import { stampedVaultId } from './vaultIdentityOnDisk'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })
const loggedEvents = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => call[0])

describe('stamped vault id', () => {
  it('logs an unreadable settings file and still answers unstamped; a missing file does not log', async () => {
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      await expect(stampedVaultId(temp.make('poutine-stamp-missing-'))).resolves.toBeUndefined()
      expect(loggedEvents(logged)).not.toContain('vault.stamped_id_unreadable')
      const root = temp.make('poutine-stamp-dir-')
      mkdirSync(join(root, 'settings', 'settings.yaml'), { recursive: true })
      await expect(stampedVaultId(root)).resolves.toBeUndefined()
      expect(loggedEvents(logged)).toContain('vault.stamped_id_unreadable')
    } finally {
      logged.mockRestore()
    }
  })
})
