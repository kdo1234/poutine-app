import { describe, expect, it } from 'vitest'
import { reuseDevServer, worktreePort } from './worktreePort'

describe('worktree-scoped Playwright dev-server ports', () => {
  it('is stable for one checkout and differs between worktrees', () => {
    const a = worktreePort(4275, '/repo/.claude/worktrees/p20-INV')
    const b = worktreePort(4275, '/repo/.claude/worktrees/p20-UXIPHONE')
    expect(worktreePort(4275, '/repo/.claude/worktrees/p20-INV')).toBe(a)
    expect(a).not.toBe(b)
    expect(a).toBeGreaterThanOrEqual(4275)
    expect(a).toBeLessThan(4675)
  })

  it('honours an explicit port override', () => {
    expect(worktreePort(4275, '/any', '5001')).toBe(5001)
  })

  it('never reuses another checkout\'s server unless explicitly asked', () => {
    expect(reuseDevServer({})).toBe(false)
    expect(reuseDevServer({ POUTINE_PLAYWRIGHT_REUSE_SERVER: '1' })).toBe(true)
  })
})

describe('Playwright web and mobile configs', () => {
  it('use worktree-scoped ports and never reuse a server implicitly', async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of ['playwright.config.ts', 'playwright.mobile.config.ts']) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).toMatch(/worktreePort\(/)
      expect(source, file).toMatch(/reuseExistingServer:\s*reuseDevServer\(\)/)
    }
  })

  it('cap browser workers so parallel WebKit runs cannot exhaust WindowServer surfaces', async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of ['playwright.config.ts', 'playwright.mobile.config.ts']) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).toMatch(/workers:\s*browserWorkers\(\)/)
    }
    // The Electron suites open real app windows: one worker each.
    for (const file of ['playwright.electron.config.ts', 'playwright.ux-audit.config.ts']) {
      expect(readFileSync(file, 'utf8'), file).toMatch(/\n\s*workers:\s*1,/)
    }
  })

  it('stop themselves before WindowServer runs out of window surfaces', async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of ['playwright.config.ts', 'playwright.mobile.config.ts']) {
      expect(readFileSync(file, 'utf8'), file).toMatch(/globalSetup:\s*\['\.\/tests\/support\/surfaceGuardSetup\.ts'/)
    }
    expect(readFileSync('tests/electron/globalSetup.ts', 'utf8')).toMatch(/startRunnerSurfaceGuard\(\)/)
    for (const file of ['playwright.electron.config.ts', 'playwright.ux-audit.config.ts']) {
      expect(readFileSync(file, 'utf8'), file).toMatch(/globalSetup:\s*\['\.\/tests\/electron\/globalSetup\.ts'/)
    }
  })
})

describe('browser worker cap (TEST-2)', () => {
  it('defaults to 3 and honours a lower override, never a higher one', async () => {
    const { browserWorkers } = await import('./worktreePort')
    expect(browserWorkers({})).toBe(3)
    expect(browserWorkers({ POUTINE_PLAYWRIGHT_WORKERS: '1' })).toBe(1)
    expect(browserWorkers({ POUTINE_PLAYWRIGHT_WORKERS: 'zero' })).toBe(3)
    expect(browserWorkers({ POUTINE_PLAYWRIGHT_WORKERS: '8' })).toBe(3)
  })

  it('refuses a run whose resolved worker count (a CLI --workers wins over the config) exceeds the cap', async () => {
    const { assertWorkerCap } = await import('./worktreePort')
    expect(() => assertWorkerCap(3)).not.toThrow()
    expect(() => assertWorkerCap(1)).not.toThrow()
    expect(() => assertWorkerCap(8)).toThrow(/TEST-2: 8 workers exceed the cap of 3/u)
    const { default: surfaceGuardSetup } = await import('./surfaceGuardSetup')
    expect(() => surfaceGuardSetup({ workers: 8 })).toThrow(/TEST-2/u)
    const { default: electronGlobalSetup } = await import('../electron/globalSetup')
    expect(() => electronGlobalSetup({ workers: 4 })).toThrow(/TEST-2/u)
  })

  it('guards the perf runner that launches the real app', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('vitest.perf.config.ts', 'utf8')).toMatch(/name: 'perf-node',[\s\S]*globalSetup: \['\.\/tests\/support\/surfaceGuardSetup\.ts'/u)
  })
})
