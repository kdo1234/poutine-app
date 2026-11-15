import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'

// The invariant monitors run in every launched app (src/app/devInvariants.ts in the
// renderer, electron/devInvariants.ts in main) and the fixture fails a test that broke one.
// These seed known-bad scenarios through the app's own bridge and check both halves fire.

let app: PoutineApp

test.afterEach(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

const notePath = (vault: string) => join(vault, 'note', 'note_demo_launch_checklist.md')
const blankNote = `+++
format = "poutine.note.v1"
id = "note_demo_launch_checklist"
createdAt = 2026-09-27T23:04:55.000Z
updatedAt = 2026-09-27T23:04:55.000Z
+++
`

async function seedViolations(page: PoutineApp['page'], path: string, blank: string) {
  await page.evaluate(async ({ path, blank }) => {
    const poutine = (window as unknown as { poutine: { writeFile: (path: string, content: string) => Promise<unknown> } }).poutine
    // Invariant 2 at Electron main's write boundary: a blank note over the launch checklist.
    // Main serves a vault's files only once the window opened it (SEC-1): retry until it has.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await poutine.writeFile(path, blank)
        break
      } catch (error) {
        if (attempt > 150 || !String(error).includes('has not mounted')) throw error
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    // Invariant 5 in the renderer: a promise nobody handles.
    void Promise.reject(new Error('seeded unhandled rejection'))
  }, { path, blank })
}

test('both processes record seeded violations, in the list, the fixture and main.log', async () => {
  app = await launchPoutine({ vault: 'seeded', allowInvariantViolations: ['blank-overwrite', 'unhandled-rejection'] })
  const vault = app.vaultPath!
  await expect.poll(() => app.page.evaluate(() => typeof (window as unknown as { __poutineInvariants?: unknown }).__poutineInvariants), { timeout: 30_000 }).toBe('object')
  expect(readFileSync(notePath(vault), 'utf8')).toContain('Launch checklist')

  await seedViolations(app.page, notePath(vault), blankNote)

  await expect.poll(async () => (await app.invariantViolations()).map((violation) => `${violation.process} ${violation.invariant}`).sort(), { timeout: 30_000 })
    .toEqual(['main blank-overwrite', 'renderer unhandled-rejection'])
  // Desktop writes the violation to main.log as it happens (electron/devInvariants.ts). The vault
  // tail only keeps events recorded after the renderer has bound a vault root, so an early
  // blank-overwrite is not in runtime-debug-tail.jsonl.
  const mainLog = join(app.profileDir, 'logs', 'main.log')
  await expect.poll(() => existsSync(mainLog) ? readFileSync(mainLog, 'utf8') : '', { timeout: 15_000 })
    .toMatch(/blank-overwrite/u)
})

test('a test that breaks an invariant it did not allow fails', async () => {
  // Expected to fail: the fixture in electronTest.ts turns the seeded violation into a failure.
  test.fail()
  app = await launchPoutine({ vault: 'seeded' })
  await expect.poll(() => app.page.evaluate(() => typeof (window as unknown as { __poutineInvariants?: unknown }).__poutineInvariants), { timeout: 30_000 }).toBe('object')
  expect(await app.page.evaluate(() => typeof (window as unknown as { __poutineInvariants?: unknown }).__poutineInvariants)).toBe('object')
  await seedViolations(app.page, notePath(app.vaultPath!), blankNote)
})
