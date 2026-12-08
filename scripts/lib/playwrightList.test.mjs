import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { playwrightConfigs, playwrightListEnv, playwrightListProblems } from './playwrightList.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const fixtures = join(repoRoot, 'scripts', 'lib', 'fixtures', 'playwright-list-ok')
const cli = join(repoRoot, 'node_modules', '@playwright', 'test', 'cli.js')

describe('playwright list check', () => {
  it('finds every Playwright config at the repo root', () => {
    expect(playwrightConfigs(repoRoot)).toEqual(['playwright.config.ts', 'playwright.electron.config.ts', 'playwright.journeys.config.ts', 'playwright.mobile.config.ts', 'playwright.ux-audit.config.ts'])
  })

  it('gives each config its own transform cache, so side-by-side listings never read a half-written file', () => {
    const dirs = playwrightConfigs(repoRoot).map((config) => playwrightListEnv(config, '/logs').PWTEST_CACHE_DIR)
    expect(new Set(dirs).size).toBe(dirs.length)
    expect(dirs.every((dir) => dir.startsWith(join('/logs', '/')))).toBe(true)
  })

  it('names a config that fails to list or lists no test, and passes one that lists tests', async () => {
    const fake = { a: { code: 0, text: 'Total: 3 tests in 1 file' }, b: { code: 1, text: 'Error: Cannot find module x' }, c: { code: 0, text: 'Total: 0 tests in 0 files' } }
    const problems = await playwrightListProblems(['a', 'b', 'c'], async (config) => fake[config])
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('b failed to list its tests')
    expect(problems[0]).toContain('Cannot find module x')
    expect(problems[1]).toContain('c listed no test')
  })

  it('fails on a real spec whose import does not load, and passes a spec that loads', async () => {
    const broken = mkdtempSync(join(tmpdir(), 'poutine-playwright-list-'))
    writeFileSync(join(broken, 'broken.config.mjs'), 'export default { testDir: ".", testMatch: /.*\\.spec\\.mjs/ }\n')
    writeFileSync(join(broken, 'broken.spec.mjs'), "import './module-that-does-not-exist.mjs'\n")
    const exec = (cwd) => async (config) => {
      const result = spawnSync(process.execPath, [cli, 'test', '--config', config, '--list'], { cwd, encoding: 'utf8' })
      return { code: result.status, text: `${result.stdout}${result.stderr}` }
    }
    try {
      const problems = await playwrightListProblems(['broken.config.mjs'], exec(broken))
      expect(problems).toHaveLength(1)
      expect(problems[0]).toContain('broken.config.mjs failed to list')
      expect(await playwrightListProblems(['ok.config.mjs'], exec(fixtures))).toEqual([])
    } finally {
      rmSync(broken, { recursive: true, force: true })
    }
  })
})
