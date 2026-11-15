import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { deviceIndexRows, launchPoutine, realProfileWrites, removeTempRoot } from '../electron/electronHarness'
import { seedLargeVault } from '../../scripts/lib/largeVault.mjs'
import { useTempDirs } from '../../src/test/tempDirs'
import { at } from '../../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// Real-app budgets (U5), measured on the built desktop app with the Electron e2e harness:
// temp profile + vault + fake home, mock keychain, Ollama unreachable, no embeddings — the
// same isolation as `npm run dev:temp`, but on the production renderer bundle.
// POUTINE_PERF_SKIP_BUILD=1 reuses an existing out/ + dist/ build.
const repoRoot = resolve(__dirname, '../..')
/**
 * Idle memory budget, as the summed physical footprint (private dirty + compressed memory —
 * what Activity Monitor's "Memory" column and jetsam count) of the Electron process tree.
 * Not `ps` RSS: on macOS RSS also counts the clean, shared Electron Framework / system
 * library pages each of the four processes maps, which stay resident whenever the machine
 * has free memory. The same build (U5) measured 313 MB RSS under memory pressure
 * and 685 MB RSS on an idle machine, while its footprint stayed ~260 MB.
 */
const idleMemoryBudgetMb = 500
/** "Idle CPU ≈ 0": average over the whole Electron process tree while nothing happens. */
const idleCpuBudgetPercent = 1
const idleWindowMs = 10_000
/**
 * Startup is not idle: one-shot work lands ~20–32 s after the window loads (the boot-time
 * LAN helper queries — paired devices, sync conflicts — time out at 20 s / 30 s when LAN
 * sync is not set up, plus Chromium's delayed flushes and a renderer burst, 0.1–0.5 s CPU
 * in total). Measuring only "5 s after the first index refresh" put that tail inside the
 * window whenever machine load slowed the launch — 1.5–1.8% in a 10 s window. The idle
 * window therefore starts after the tail, and after the index settles. Those queries used
 * to retry for another 30–60 s (main woke at ~41 s, ~61 s and ~91 s, inside the window);
 * electron/lanSyncHelperRequest.ts no longer retries while the helper is unconfigured.
 */
const startupTailMs = 35_000
/** First open of a 10k-object vault (no index yet): full read + SQLite index build. Was ~198 s. */
const coldOpen10kBudgetMs = 30_000
/** Reopen of the same vault: the persisted index fast path, no object file reads. */
const warmOpen10kBudgetMs = 10_000
// Opening a note whose poutine-view block lists 200 rows in a 400-object vault: 3x the measured p95 (about 460 ms; samples 405, 461, 462 ms).
const view200OpenBudgetMs = 1_500

type ProcessRow = { pid: number; ppid: number; rssKb: number; cpuSeconds: number }

function cpuSeconds(value: string) {
  // ps cputime: [[dd-]hh:]mm:ss.ss
  const restSource = value.includes('-') ? value.split('-') : ['0', value]
  const [days, ] = restSource
  const rest = at(restSource, 1)
  return Number(days) * 86_400 + rest.split(':').map(Number).reduce((total, part) => total * 60 + part, 0)
}

/** The Electron main process and all its descendants (renderer, GPU, utility, helpers). */
function processTree(rootPid: number): ProcessRow[] {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,cputime=']).toString().trim().split('\n').map((line) => {
    const cputimeSource = line.trim().split(/\s+/)
    const [pid, ppid, rss, ] = cputimeSource
    const cputime = at(cputimeSource, 3)
    return { pid: Number(pid), ppid: Number(ppid), rssKb: Number(rss), cpuSeconds: cpuSeconds(cputime) }
  })
  const tree = new Set([rootPid])
  for (let grew = true; grew;) {
    grew = false
    for (const row of rows) {
      if (!tree.has(row.pid) && tree.has(row.ppid)) {
        tree.add(row.pid)
        grew = true
      }
    }
  }
  return rows.filter((row) => tree.has(row.pid))
}

/** Summed phys_footprint (MB) of `pids`, from macOS `footprint`. */
function physFootprintMb(pids: number[]): number {
  const args = ['-f', 'bytes', '--noCategories', ...pids.flatMap((pid) => ['-p', String(pid)])]
  const output = execFileSync('/usr/bin/footprint', args, { maxBuffer: 16 * 1024 * 1024 }).toString()
  const bytes = [...output.matchAll(/^\s*phys_footprint: (\d+) B$/gmu)].map((match) => Number(match[1]))
  if (bytes.length !== pids.length) throw new Error(`footprint reported ${bytes.length} of ${pids.length} processes:\n${output}`)
  return bytes.reduce((sum, value) => sum + value, 0) / 1024 / 1024
}

/** Desktop sends runtime diagnostics to the profile's main.log (runtimeDiagnostics.ts), under logs/, not into the vault. */
function refreshDoneCount(profileDir: string) {
  const log = join(profileDir, 'logs', 'main.log')
  if (!existsSync(log)) return 0
  return readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('refresh_done')).length
}

async function waitUntil(label: string, done: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`)
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
  }
}

beforeAll(() => {
  if (process.env.POUTINE_PERF_SKIP_BUILD === '1') return
  const result = spawnSync('npx', ['electron-vite', 'build'], { cwd: repoRoot, stdio: 'ignore' })
  if (result.status !== 0) throw new Error(`electron-vite build failed with ${result.status}`)
}, 300_000)

describe('desktop app performance budgets', () => {
  it(`idles under ${idleMemoryBudgetMb} MB memory footprint and ~0% CPU with a vault open`, async () => {
    const app = await launchPoutine({ vault: 'seeded' })
    const loadedAt = Date.now()
    try {
      await waitUntil('the vault index', () => refreshDoneCount(app.profileDir) > 0, 60_000)
      await app.page.waitForTimeout(Math.max(5_000, loadedAt + startupTailMs - Date.now()))
      const before = processTree(app.pid)
      const startedAt = Date.now()
      await new Promise((resolveDelay) => setTimeout(resolveDelay, idleWindowMs))
      const after = processTree(app.pid)
      const wallSeconds = (Date.now() - startedAt) / 1000
      const cpuPercent = 100 * (after.reduce((sum, row) => sum + row.cpuSeconds, 0) - before.reduce((sum, row) => sum + row.cpuSeconds, 0)) / wallSeconds
      const rssMb = after.reduce((sum, row) => sum + row.rssKb, 0) / 1024
      const footprintMb = physFootprintMb(after.map((row) => row.pid))
      expect(after.length, 'Electron process tree').toBeGreaterThan(1)
      expect(footprintMb, `idle memory footprint ${Math.round(footprintMb)} MB across ${after.length} processes (RSS incl. shared framework pages ${Math.round(rssMb)} MB)`).toBeLessThan(idleMemoryBudgetMb)
      expect(cpuPercent, `idle CPU ${cpuPercent.toFixed(2)}% over ${wallSeconds.toFixed(1)} s`).toBeLessThan(idleCpuBudgetPercent)
    } finally {
      await app.close()
    }
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }, 180_000)

  it('opens a 10k-object vault within budget, cold and warm', async () => {
    const root = temp.make('poutine-perf-')
    const vaultPath = join(root, 'vault')
    const profileDir = join(root, 'profile')
    mkdirSync(vaultPath)
    seedLargeVault(vaultPath, { objects: 10_000 })
    try {
      for (const [label, budgetMs] of [['cold', coldOpen10kBudgetMs], ['warm', warmOpen10kBudgetMs]] as const) {
        const before = refreshDoneCount(profileDir)
        const startedAt = Date.now()
        const app = await launchPoutine({ vault: 'empty', root })
        try {
          await waitUntil(`the ${label} vault open`, () => refreshDoneCount(profileDir) > before, budgetMs * 4)
          const openMs = Date.now() - startedAt
          expect(openMs, `${label} open of a 10k-object vault took ${openMs} ms`).toBeLessThan(budgetMs)
          if (label === 'cold') expect(deviceIndexRows(app, 'select count(*) as n from sqlite_master'), 'the device index in the profile').not.toBeNull()
        } finally {
          await app.close()
        }
      }
    } finally {
      removeTempRoot({ root })
    }
  }, 400_000)

  it('opens a note with a 200-row poutine-view block within budget', async () => {
    const root = temp.make('poutine-perf-')
    const vaultPath = join(root, 'vault')
    mkdirSync(vaultPath)
    seedLargeVault(vaultPath, { objects: 400 })
    writeFileSync(join(vaultPath, 'note', 'note_view200.md'), ['+++', 'format = "poutine.note.v1"', 'id = "note_view200"', 'createdAt = 1700000000000', 'updatedAt = 1700000000000', 'pinned = false', 'archived = false', 'sequence = 0', 'people = []', 'sourceQuoteText = ""', '+++', 'View200 host note', '', '```poutine-view', 'kind: task', 'columns: [name, dueDate, status]', 'limit: 200', 'view: table', '```', ''].join('\n'))
    const app = await launchPoutine({ vault: 'empty', root })
    try {
      const { page } = app
      await page.getByRole('button', { name: 'Notes', exact: true }).click()
      const rows = page.locator('.poutine-view-block tbody tr, [class*="poutine-view"] tbody tr')
      const startedAt = Date.now()
      await page.getByText('View200 host note').first().click()
      await expect.poll(() => rows.count(), { timeout: 60_000 }).toBe(200)
      const openMs = Date.now() - startedAt
      expect(openMs, `opening a note with a 200-row view block took ${openMs} ms`).toBeLessThan(view200OpenBudgetMs)
    } finally {
      await app.close()
      removeTempRoot({ root })
    }
  }, 180_000)
})
