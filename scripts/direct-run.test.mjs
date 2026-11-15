import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const scripts = [
  'scripts/chaos-campaign.mjs',
  'scripts/dev-server-manager.mjs',
  'scripts/gitlab-live-test.mjs',
  'scripts/hang-watchdog.mjs',
  'scripts/ios-smoke.mjs',
  'scripts/mirror-probe.mjs',
  'scripts/mobile-simulator-ui-test.mjs',
  'scripts/mutation-test.mjs',
  'scripts/native-nightly.mjs',
  'scripts/sync-soak.mjs',
]

describe('direct-run scripts', () => {
  it('uses import.meta.main, which still runs the script through a symlink', () => {
    for (const file of scripts) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).toMatch(/if \(import\.meta\.main\)/u)
      expect(text, file).not.toMatch(/process\.argv\[1\][^\n]{0,80}import\.meta\.url|import\.meta\.url[^\n]{0,40}process\.argv\[1\]/u)
    }
    const dir = temp.make('poutine-direct-run-')
    try {
      const real = join(dir, 'real.mjs')
      writeFileSync(real, 'if (import.meta.main) console.log("ran")\n')
      const link = join(dir, 'link.mjs')
      symlinkSync(real, link)
      expect(execFileSync(process.execPath, [link], { encoding: 'utf8' })).toBe('ran\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
