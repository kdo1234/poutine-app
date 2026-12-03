import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { slashPath } from '../../src/domain/vaultPathIdentity'
import { expect, test } from './electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'

// Idle no-write guard: once startup has settled, an idle app with a vault open writes
// nothing — no vault files, no git objects and no growth of its own diagnostics log.
// A self-feeding loop (a diagnostics append reported as a vault change, logged as another
// diagnostic, …) keeps the app busy forever: it made iOS XCUITests hang waiting for the
// app to go idle, and it shows up here as diagnostics files that keep changing.

/** One-shot startup work (boot-time LAN helper queries time out at 20 s / 30 s) — see tests/perf/desktopApp.perf.test.ts. */
const startupTailMs = 35_000
const idleWindowMs = 20_000

let app: PoutineApp

test.beforeEach(async () => {
  app = await launchPoutine({ vault: 'seeded' })
})

test.afterEach(async () => {
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

type FileStamp = { size: number; mtimeMs: number }

/** size + mtime of every file under the vault, .git and .poutine included. */
function vaultSnapshot(vaultPath: string): Map<string, FileStamp> {
  const files = new Map<string, FileStamp>()
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) {
        const stats = statSync(path)
        files.set(relative(vaultPath, path), { size: stats.size, mtimeMs: stats.mtimeMs })
      }
    }
  }
  visit(vaultPath)
  return files
}

function changedFiles(before: Map<string, FileStamp>, after: Map<string, FileStamp>): string[] {
  const changed = new Set<string>()
  for (const [path, stamp] of after) {
    const previous = before.get(path)
    if (!previous || previous.size !== stamp.size || previous.mtimeMs !== stamp.mtimeMs) changed.add(path)
  }
  for (const path of before.keys()) if (!after.has(path)) changed.add(path)
  // Windows keeps its vault lock alive with a heartbeat: it cannot identify a process by its start (WN11).
  const heartbeat = (path: string) => process.platform === 'win32' && slashPath(path) === '.poutine/instance-owner.json'
  return [...changed].filter((path) => !heartbeat(path)).sort()
}

function refreshDone(vaultPath: string) {
  // Desktop writes the tail file, not runtime-debug.jsonl (src/services/runtimeDiagnostics.ts diagnosticTailRelativePath).
  const log = join(vaultPath, '.poutine', 'diagnostics', 'runtime-debug-tail.jsonl')
  return existsSync(log) && readFileSync(log, 'utf8').includes('"refresh_done"')
}

test('an idle app with a vault open writes nothing once startup has settled', async () => {
  test.setTimeout(startupTailMs + idleWindowMs + 60_000)
  const vaultPath = app.vaultPath!
  const launchedAt = Date.now()
  await expect.poll(() => refreshDone(vaultPath), { timeout: 60_000 }).toBe(true)
  await app.page.waitForTimeout(Math.max(5_000, launchedAt + startupTailMs - Date.now()))

  const before = vaultSnapshot(vaultPath)
  await app.page.waitForTimeout(idleWindowMs)
  const after = vaultSnapshot(vaultPath)

  const diagnosticsLog = join('.poutine', 'diagnostics', 'runtime-debug-tail.jsonl')
  const grewBy = (after.get(diagnosticsLog)?.size ?? 0) - (before.get(diagnosticsLog)?.size ?? 0)
  expect(changedFiles(before, after), `files written during ${idleWindowMs / 1000} s idle (diagnostics log grew ${grewBy} bytes)`).toEqual([])
})

test("the app's own diagnostics writes are not broadcast as vault changes", async () => {
  const vaultPath = app.vaultPath!
  await expect.poll(() => refreshDone(vaultPath), { timeout: 60_000 }).toBe(true)
  const reported = await app.page.evaluate(async (root) => {
    type Change = { root?: string; path?: string; relativePath?: string }
    const poutine = (window as unknown as { poutine: {
      onVaultChanged: (callback: (root: string, change?: Change | Change[]) => void) => () => void
      appendFile: (path: string, content: string) => Promise<unknown>
      writeFile: (path: string, content: string) => Promise<unknown>
    } }).poutine
    const changes: Change[] = []
    const off = poutine.onVaultChanged((_root, change) => { changes.push(...(Array.isArray(change) ? change : change ? [change] : [])) })
    await poutine.appendFile(`${root}/.poutine/diagnostics/runtime-debug.jsonl`, '{"category":"e2e","event":"probe"}\n')
    await poutine.writeFile(`${root}/.poutine/diagnostics/runtime-debug-tail.jsonl`, '{"category":"e2e","event":"probe"}\n')
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_500))
    off()
    return changes.map((change) => change.path ?? change.relativePath ?? '')
  }, vaultPath)
  expect(reported.filter((path) => path.includes('.poutine/diagnostics/'))).toEqual([])
})
