/**
 * GH9: the one self-deleting temp folder for tests. `useTempDirs()` at file or describe level
 * registers the cleanup hook; `make()` creates a folder under the OS temp folder that is removed
 * after each test (or after the file, with `{ until: 'all' }`), even when the test fails. The
 * principle ratchet `test-mkdtemp-without-cleanup` (0) fails on a test that makes a temp folder
 * with no removal in an after hook, a `finally`, or one of the shared helpers.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach } from 'vitest'
import { removeTreeSync } from '../../electron/atomicWrite'

export function useTempDirs(prefix = 'poutine-test-', { until = 'each' }: { until?: 'each' | 'all' } = {}): { make: (name?: string) => string } {
  const made: string[] = []
  ;(until === 'all' ? afterAll : afterEach)(() => {
    for (const dir of made.splice(0)) removeTreeSync(dir)
  })
  return {
    make: (name = prefix) => {
      const dir = mkdtempSync(join(tmpdir(), name))
      made.push(dir)
      return dir
    },
  }
}
