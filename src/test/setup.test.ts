import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getConfig } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { objectAutosaveDelayMs } from '../app/uiText'
import { setupAppTestLifecycle } from './appTestUtils'

// Guards against the load-sensitive timeouts that made whole-app UI tests flaky in full runs.
describe('test setup timeouts', () => {
  it('waits at least 5 s for async UI queries', () => {
    expect(getConfig().asyncUtilTimeout).toBeGreaterThanOrEqual(5000)
  })

  it('gives each test at least 30 s', () => {
    const source = readFileSync(join(process.cwd(), 'vitest.config.ts'), 'utf8')
    expect(Number(/testTimeout:\s*(\d+)/.exec(source)?.[1] ?? 0)).toBeGreaterThanOrEqual(30000)
  })
})

describe('app test lifecycle', () => {
  setupAppTestLifecycle()

  // Slow typing under load must not race a 2 s autosave (it saved "Indexed Proj").
  it('keeps autosave out of the way unless a test opts in', () => {
    expect(objectAutosaveDelayMs()).toBeGreaterThanOrEqual(60_000)
  })
})
