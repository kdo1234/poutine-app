// Registry of every desktop app the e2e harness launches, so none is ever left running.
//
// Test apps used to outlive their runs (four were found still open after 5–9 hours) when a
// test timed out, a worker was killed or the runner was interrupted before `app.close()`.
// Each launch is recorded in memory and as a file under test-results/.electron-apps/, and
// is killed (its whole process group: main, GPU, renderer and helper processes):
//   - after every test, by the auto fixture in electronTest.ts — including a timed-out test;
//   - when the worker process exits or gets SIGINT/SIGTERM (installAppReaper);
//   - in the Playwright global teardown (reapRegisteredApps), from the files — which also
//     catches apps of a worker that was SIGKILLed or of an earlier crashed run.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export type RegisteredApp = {
  /** Electron main PID; the app runs in its own process group (pgid = pid). */
  pid: number
  /** The process (runner worker) that launched it. */
  ownerPid: number
  /** Playwright run id (POUTINE_E2E_RUN_ID, set by the global setup), if any. */
  runId: string
  /** Temp root of the app's fake home/profile/vault. */
  root: string
  startedAt: number
  /** Title of the test that launched it, when known. */
  testTitle?: string
}

function appRegistryDir(): string {
  return process.env.POUTINE_E2E_APP_REGISTRY ?? join(repoRoot, 'test-results', '.electron-apps')
}

const liveApps = new Map<number, RegisteredApp>()

export function registerApp(app: Omit<RegisteredApp, 'ownerPid' | 'runId' | 'startedAt'> & Partial<Pick<RegisteredApp, 'startedAt'>>): RegisteredApp {
  const entry: RegisteredApp = { ownerPid: process.pid, runId: process.env.POUTINE_E2E_RUN_ID ?? '', startedAt: Date.now(), ...app }
  liveApps.set(entry.pid, entry)
  try {
    mkdirSync(appRegistryDir(), { recursive: true })
    writeFileSync(join(appRegistryDir(), `${entry.pid}.json`), `${JSON.stringify(entry)}\n`)
  } catch {
    // The in-memory registry still covers this process.
  }
  installAppReaper()
  return entry
}

export function unregisterApp(pid: number) {
  liveApps.delete(pid)
  rmSync(join(appRegistryDir(), `${pid}.json`), { force: true })
}

/** Apps this process launched that are still registered (launched at or after `since`). */
function liveAppsLaunchedHere(since = 0): RegisteredApp[] {
  return [...liveApps.values()].filter((app) => app.startedAt >= since)
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The command line of `pid`, or '' when it is gone. */
function commandOf(pid: number): string {
  try {
    return execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/** Whether `pid` is still a harness-launched Electron app (guards against PID reuse). */
function looksLikeTestApp(pid: number): boolean {
  const command = commandOf(pid)
  return /Electron/u.test(command) && command.includes('--use-mock-keychain')
}

/** SIGKILLs an app's process group (and the pid itself), synchronously. */
/** Asks the app alone to quit, as macOS does on Cmd-Q or logout: its children (git, the index
 *  service) stay up for the quit-time flush. killAppNow reaps the group after. */
export function signalAppOnly(pid: number, signal: NodeJS.Signals = 'SIGTERM') {
  try { process.kill(pid, signal) } catch { /* process gone */ }
}

export function killAppNow(pid: number, signal: NodeJS.Signals = 'SIGKILL') {
  try { process.kill(-pid, signal) } catch { /* group gone */ }
  try { process.kill(pid, signal) } catch { /* process gone */ }
}

/** Kills and unregisters every app this process still has registered. Returns what it killed. */
export function reapAppsLaunchedHere(reason: string, since = 0): RegisteredApp[] {
  const reaped = liveAppsLaunchedHere(since)
  for (const app of reaped) {
    if (isProcessAlive(app.pid)) {
      killAppNow(app.pid)
      process.stderr.write(`[electron-e2e] ${reason}: killed abandoned test app pid ${app.pid}${app.testTitle ? ` ("${app.testTitle}")` : ''} started ${Math.round((Date.now() - app.startedAt) / 1000)} s ago\n`)
    }
    unregisterApp(app.pid)
  }
  return reaped
}

/**
 * Kills every registered app from the registry files: those of `runId` (this run), and
 * those whose launching process is gone (earlier crashed/killed runs). PIDs that no longer
 * belong to a harness app are just unregistered.
 */
export function reapRegisteredApps(reason: string, runId = process.env.POUTINE_E2E_RUN_ID ?? ''): RegisteredApp[] {
  let files: string[]
  try {
    files = readdirSync(appRegistryDir()).filter((name) => name.endsWith('.json'))
  } catch {
    return []
  }
  const reaped: RegisteredApp[] = []
  for (const file of files) {
    const path = join(appRegistryDir(), file)
    let app: RegisteredApp
    try {
      app = JSON.parse(readFileSync(path, 'utf8')) as RegisteredApp
    } catch {
      rmSync(path, { force: true })
      continue
    }
    const ours = (runId && app.runId === runId) || !isProcessAlive(app.ownerPid)
    if (!ours) continue
    if (isProcessAlive(app.pid) && looksLikeTestApp(app.pid)) {
      killAppNow(app.pid)
      reaped.push(app)
      process.stderr.write(`[electron-e2e] ${reason}: killed leftover test app pid ${app.pid}${app.testTitle ? ` ("${app.testTitle}")` : ''} started ${Math.round((Date.now() - app.startedAt) / 1000)} s ago (root ${app.root})\n`)
    }
    rmSync(path, { force: true })
  }
  return reaped
}

let reaperInstalled = false

/** Kills this process's registered apps when it exits or is interrupted. Idempotent. */
function installAppReaper() {
  if (reaperInstalled) return
  reaperInstalled = true
  process.on('exit', () => { reapAppsLaunchedHere('process exit') })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      reapAppsLaunchedHere(signal)
      // Re-raise with the default handler so the process still stops as it would have.
      process.kill(process.pid, signal)
    })
  }
}
