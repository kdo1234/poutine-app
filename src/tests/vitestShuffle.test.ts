import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import config, { shuffleSequence } from '../../vitest.config'

describe('vitest file shuffle (SHUFFLE-RUN)', () => {
  it('shuffles test files in the root config and leaves isolation as the node project sets it', () => {
    expect(config.test?.sequence).toBe(shuffleSequence)
    expect(shuffleSequence).toEqual({ shuffle: { files: true, tests: false } })
    const projects = (config.test?.projects ?? []) as { test?: { name?: string; isolate?: boolean } }[]
    expect(projects.find((p) => p.test?.name === 'node')?.test?.isolate).toBe(false)
  })

  it('prints the seed it was given, so a failing run replays', () => {
    const seeded = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--sequence.seed=4242', '--project=node', 'scripts/dev/gate-why.test.mjs', '--reporter=dot'], { encoding: 'utf8', timeout: 120_000 })
    expect(`${seeded.stdout}${seeded.stderr}`).toContain('Running tests with seed "4242"')
  })
})
