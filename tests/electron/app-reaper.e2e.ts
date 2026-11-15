import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { isProcessAlive } from './appRegistry'
import { launchPoutine, repoRoot } from './electronHarness'

// Hang-proofing: a test that abandons its app mid-test — it fails (or times out) without
// ever calling app.close() — must not leave the app running (tests/electron/appRegistry.ts,
// the auto fixture in electronTest.ts, which runs the same way after a test timeout). The
// first test is expected to fail; the second checks that its app is gone.

const probeDir = join(repoRoot, 'test-results', '.electron-app-reaper', process.env.POUTINE_E2E_RUN_ID ?? 'local')
const pidFile = (name: string) => join(probeDir, `${name}.pid`)

test('abandons its app by throwing mid-test', async () => {
  test.fail()
  const app = await launchPoutine({ vault: 'empty' })
  mkdirSync(probeDir, { recursive: true })
  writeFileSync(pidFile('thrown'), String(app.pid))
  expect(isProcessAlive(app.pid)).toBe(true)
  throw new Error('abandoned mid-test on purpose')
})

test('no abandoned app is left running', async () => {
  for (const name of ['thrown']) {
    const pid = Number(readFileSync(pidFile(name), 'utf8'))
    expect(pid, name).toBeGreaterThan(0)
    await expect.poll(() => isProcessAlive(pid), { message: `${name} app pid ${pid}`, timeout: 10_000 }).toBe(false)
  }
})

test('every spec takes `test` from electronTest.ts, so the reaper fixture covers it', () => {
  const specsDir = join(repoRoot, 'tests', 'electron')
  const bypassing = readdirSync(specsDir)
    .filter((name) => name.endsWith('.e2e.ts'))
    .filter((name) => /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*'@playwright\/test'/u.test(readFileSync(join(specsDir, name), 'utf8')))
  expect(bypassing).toEqual([])
})
