// Launches the built desktop app (out/ + dist/, from `npx electron-vite build`) against a
// throwaway world and drives it over the Chrome DevTools Protocol:
//   - HOME and CFFIXED_USER_HOME point at a fake home, so every macOS path Electron
//     resolves (Application Support, Logs, Documents, Crashpad) lands inside it; the
//     developer's real ~/Library/Application Support/Poutine cannot be reached.
//   - POUTINE_PROFILE_DIR / POUTINE_VAULT give the app its temp profile and vault
//     (electron/runtimeProfile.ts), exactly like `npm run dev:temp`.
//   - --use-mock-keychain makes safeStorage use Chromium's mock keychain, so saving a
//     key never creates or prompts for a login-Keychain item.
//   - The profile starts with Ollama pointed at an unreachable port and semantic-search
//     embeddings off, so no spec talks to (or loads a model into) a local Ollama.
import { slashPath } from '../../src/domain/vaultPathIdentity'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer as createHttpServer, type RequestListener } from 'node:http'
import { connect } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, test, type Browser, type Locator, type Page } from '@playwright/test'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'
import { waitForDevToolsPort } from '../../scripts/lib/devToolsPort.mjs'
import type { AppCaptureSource } from '../support/failureCapture'
import { allowSpecPort } from '../support/socketGuard'
import { isProcessAlive, killAppNow, registerApp, signalAppOnly, unregisterApp } from './appRegistry'
import { runGit } from '../../electron/commandRunner'
import { controlListenPath } from '../../electron/testControl'
import { withRepoWriteLock } from '../../electron/repoWriteLock'
import { runtimeDebugLogRelativePath } from '../../src/domain/vaultLogRetention'

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * The echo-engine speech helper the specs drive. globalSetup (re)builds this debug
 * product from the current sources on macOS, so a spec never runs against a stale
 * binary left by an older build (e.g. one without the E3 `llm*` commands).
 */
const speechHelperDebugBinary = join(repoRoot, 'mac/BluetoothSyncHelper/.build/debug/PoutineSpeechHelper')
const lanSyncHelperDebugBinary = join(repoRoot, 'mac/BluetoothSyncHelper/.build/debug/PoutineLanSyncHelper')

export function builtSpeechHelper(): string | undefined {
  return existsSync(speechHelperDebugBinary) ? speechHelperDebugBinary : undefined
}

export type VaultMode = 'none' | 'empty' | 'seeded'

/** A violation the app's invariant monitors recorded (src/app/devInvariantRules.ts). */
export type AppInvariantViolation = { id: string; invariant: string; message: string; process: 'renderer' | 'main'; details: Record<string, unknown> }

/**
 * Violations collected from every app a test closed (drained by the fixture in
 * electronTest.ts, which fails a passing test that recorded any).
 */
const collectedInvariantViolations: AppInvariantViolation[] = []

export function drainInvariantViolations(): AppInvariantViolation[] {
  return collectedInvariantViolations.splice(0)
}

/** An app's failure-capture source plus the means to stop its window's trace (tests/support/failureCapture.ts). */
export type LaunchedCapture = AppCaptureSource & { stopTrace: () => Promise<void> }
const launchedCaptures: LaunchedCapture[] = []

/** The apps launched since the last call (the electronTest.ts fixture keeps their capture after a failure). */
export function drainLaunchedCaptures(): LaunchedCapture[] {
  return launchedCaptures.splice(0)
}

export type PoutineApp = {
  page: Page
  /** PID of the Electron main process (its descendants are the renderer, GPU and utility processes). */
  pid: number
  /** Asks the app to quit as its user would, without waiting for it to end (requestQuit). */
  requestQuit: () => Promise<void>
  /** Temp root holding the fake home, the profile and the vault. */
  root: string
  fakeHome: string
  profileDir: string
  /** The vault opened at launch (null for `vault: 'none'`). */
  vaultPath: string | null
  /** Where the real profile would be if the app ignored the temp profile. */
  unguardedProfileDir: string
  /** App log lines (stdout + stderr) captured so far. */
  logs: string[]
  /** The window's console errors and uncaught page errors, oldest first. */
  rendererErrors: string[]
  /** URLs/paths the app handed to the OS (browser, System Settings, Finder) — recorded, not opened. */
  externalOpens: () => Array<{ kind: string; target: string }>
  /** Waits for the app's invariant monitors to settle and returns what they recorded (both processes). */
  invariantViolations: () => Promise<AppInvariantViolation[]>
  /** Native dialogs the app asked for — recorded and answered as cancelled, never shown. */
  nativeDialogs: () => Array<{ kind: string; title?: string; message?: string; answered?: string }>
  /** Closes the app; first collects its invariant violations for the test fixture. */
  close: () => Promise<void>
  /** Pages on the DevTools connection. A renderer crash leaves that connection's page dead after Electron reloads it, so this attaches again. */
  openPages: () => Promise<Page[]>
}

async function settledInvariantViolations(page: Page | null): Promise<AppInvariantViolation[] | null> {
  if (!page || page.isClosed()) return null
  return await Promise.race([
    page.evaluate(async () => {
      const monitors = (window as unknown as { __poutineInvariants?: { settle: () => Promise<unknown[]> } }).__poutineInvariants
      return monitors ? await monitors.settle() as AppInvariantViolation[] : null
    }).catch(() => null),
    // settle() is bounded (20 s); a page too busy to answer at all is itself a finding.
    delay(30_000).then((): AppInvariantViolation[] => [{ id: 'harness-settle-timeout', invariant: 'settle-timeout', message: 'the invariant monitors did not settle within 30 s (a busy loop in the page?)', process: 'renderer', details: {} }]),
  ])
}

export function electronBinary(): string {
  // The `electron` package's main export is the binary path.
  return createRequire(import.meta.url)('electron') as string
}

/** A local page server for the in-app browser: `handler` answers every request on 127.0.0.1. */
export function serveLocalHttp(handler: RequestListener): Promise<{ origin: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = createHttpServer(handler)
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({ origin: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(() => done())) })
    })
  })
}

function delay(ms: number) {
  return new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms))
}

/** The running Playwright test's title, when launched from one (the perf suite runs under vitest). */
function currentTestTitle(): string | undefined {
  try {
    return test.info().titlePath.slice(1).join(' › ')
  } catch {
    return undefined
  }
}

async function waitFor<T>(label: string, probe: () => Promise<T | null | undefined>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null
  while (Date.now() < deadline) {
    try {
      const value = await probe()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200))
  }
  throw new Error(`Timed out waiting for ${label}${lastError instanceof Error ? `: ${lastError.message}` : ''}`)
}

/** A command's output for a failure report, or why it gave none. */
function reportCommand(command: string, args: string[], timeoutMs = 10_000) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs })
  return `$ ${command} ${args.join(' ')}\n${result.error ? `(${result.error.message})` : `${result.stdout}${result.stderr}`.trim() || '(no output)'}`
}

/**
 * What a launch whose DevTools port never opened leaves for the diagnosis (S31f): the app's
 * stdout and stderr, the tail of every log file in its profile, who holds the port, the app's
 * process tree and a 3 s stack sample of main. Written to the test's output folder (the root's
 * own folder outside a Playwright test); returns the file.
 */
function writeLaunchFailureReport(input: { pid: number; port: number | null; root: string; profileDir: string; logs: readonly string[] }) {
  const logDir = join(input.profileDir, 'logs')
  const logFiles = existsSync(logDir) ? readdirSync(logDir).filter((name) => name.endsWith('.log')) : []
  const sections = [
    `pid ${input.pid}, DevTools port ${input.port ?? 'not printed'}, alive ${input.pid ? isProcessAlive(input.pid) : false}`,
    `== stdout + stderr (${input.logs.length} lines)\n${input.logs.slice(-200).join('\n')}`,
    ...logFiles.map((name) => `== ${name} (tail)\n${readFileSync(join(logDir, name), 'utf8').split('\n').slice(-200).join('\n')}`),
    `== port\n${input.port ? reportCommand('/usr/sbin/lsof', ['-nP', `-iTCP:${input.port}`]) : 'no DevTools listening line on stderr'}`,
    ...(input.pid ? [
      `== process group\n${reportCommand('/bin/ps', ['-o', 'pid,ppid,stat,etime,%cpu,rss,command', '-g', String(input.pid)])}`,
      `== sample of main\n${reportCommand('/usr/bin/sample', [String(input.pid), '3'], 30_000)}`,
    ] : []),
  ]
  let file = join(input.root, 'app-launch-failure.txt')
  try {
    file = test.info().outputPath('app-launch-failure.txt')
    mkdirSync(dirname(file), { recursive: true })
  } catch { /* not inside a Playwright test */ }
  writeFileSync(file, `${sections.join('\n\n')}\n`)
  return file
}

function assertBuilt() {
  if (!existsSync(join(repoRoot, 'out', 'main', 'main.js')) || !existsSync(join(repoRoot, 'dist', 'index.html'))) {
    throw new Error('Build the app first: npx electron-vite build (the e2e global setup does this unless POUTINE_E2E_SKIP_BUILD=1).')
  }
}

/** Environment for the app: the caller's env minus anything that could point it at real data. */
export function appEnv(paths: { root: string; fakeHome: string; profileDir: string; vaultPath: string | null }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    // VITEST would send main.log to the vitest temp dir (electron/logger.ts). The e2e app writes it in the profile.
    if (key.startsWith('POUTINE_') || key.startsWith('ELECTRON_RUN_AS_NODE') || key === 'VITE_DEV_SERVER_URL' || key === 'ELECTRON_RENDERER_URL' || key === 'VITEST' || key.startsWith('VITEST_')) delete env[key]
  }
  return {
    ...env,
    HOME: paths.fakeHome,
    CFFIXED_USER_HOME: paths.fakeHome,
    // Git needs an identity for vault commits; the fake home has no ~/.gitconfig.
    GIT_AUTHOR_NAME: 'Poutine E2E',
    GIT_AUTHOR_EMAIL: 'e2e@example.invalid',
    GIT_COMMITTER_NAME: 'Poutine E2E',
    GIT_COMMITTER_EMAIL: 'e2e@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1',
    POUTINE_PROFILE_DIR: paths.profileDir,
    ...(paths.vaultPath ? { POUTINE_VAULT: paths.vaultPath } : {}),
    // Port 0: the app binds an ephemeral port itself and prints it (scripts/lib/devToolsPort.mjs).
    POUTINE_REMOTE_DEBUG_PORT: '0',
    // Keep test windows off the owner's main screen (electron/windowPlacement.ts).
    POUTINE_WINDOW_DISPLAY: process.env.POUTINE_WINDOW_DISPLAY ?? 'secondary',
    // Test windows never take keyboard focus: keys typed in another app can't land in a
    // test's editor; CDP input needs no OS focus (electron/windowPlacement.ts).
    POUTINE_WINDOW_INACTIVE: '1',
    // The LAN sync helper runs (identity + trust store in the temp profile, never the
    // Keychain: electron/lanSyncHelperPath.ts) but never advertises on the owner's network.
    POUTINE_HELPER_NO_BONJOUR: '1',
    // The helper globalSetup just built. The app prefers a release build when one exists, and a
    // worktree's release build is from whenever it last ran one, so specs would test old code.
    POUTINE_LAN_SYNC_HELPER: lanSyncHelperDebugBinary,
    // Browser/System Settings/Finder hand-offs are recorded, never opened (electron/externalOpen.ts).
    POUTINE_EXTERNAL_OPEN_LOG: externalOpenLogPath(paths.root),
    // Debug-only invariant monitors in main and the renderer (docs/testing-strategy.md).
    POUTINE_INVARIANTS: '1',
    // Native open/save panels and message boxes are recorded and cancelled, never shown: a
    // window-modal sheet would swallow every later CDP click (electron/nativeDialogGuard.ts).
    POUTINE_NATIVE_DIALOG_LOG: nativeDialogLogPath(paths.root),
  }
}

function externalOpenLogPath(root: string) {
  return join(root, 'external-opens.log')
}

function nativeDialogLogPath(root: string) {
  return join(root, 'native-dialogs.log')
}

function readNativeDialogs(root: string): Array<{ kind: string; title?: string; message?: string; answered?: string }> {
  const file = nativeDialogLogPath(root)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { kind: string; title?: string; message?: string })
}

function readExternalOpens(root: string): Array<{ kind: string; target: string }> {
  const file = externalOpenLogPath(root)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { kind: string; target: string })
}

/** Starting app settings: no network model endpoints, no background embedding. `format` is
 *  electron/appSettingsFile.ts `appSettingsFormat`: main refuses a settings.json without it (S28). */
export const hermeticSettings = {
  format: 'poutine.appSettings.v1',
  ollamaBaseUrl: 'http://127.0.0.1:9',
  embeddingModel: '',
}

function devToolsPages(connected: Browser): Page[] {
  return connected.contexts().flatMap((context) => context.pages()).filter((candidate) => !candidate.isClosed())
}

/** True when every page's DevTools target has crashed. Any other failure is not a crash. */
async function everyPageCrashed(pages: readonly Page[]): Promise<boolean> {
  if (pages.length === 0) return false
  const crashed = await Promise.all(pages.map((candidate) => candidate.evaluate(() => true).then(() => false, (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    return message.includes('crashed')
  })))
  return crashed.every(Boolean)
}

/**
 * `env`: extra variables for the app (POUTINE_* from the test runner's own env are stripped).
 * `allowInvariantViolations`: invariants this test breaks on purpose (the invariant monitors
 * run in every launched app; any other violation fails the test — electronTest.ts).
 */
/**
 * Asks the app alone to quit: SIGTERM on macOS and Linux, as Cmd-Q or a logout does, so its children
 * stay up for the quit-time flush. Windows has no such signal (SIGTERM ends the process at once, with
 * nothing flushed), so there the app is asked over its control socket to run app.quit().
 */
async function requestQuit(pid: number, controlSocket: string | undefined): Promise<void> {
  if (process.platform !== 'win32' || !controlSocket) {
    signalAppOnly(pid)
    return
  }
  // A page that never loaded, or a main too busy to answer, is killed by the caller's timer.
  await Promise.race([testControl(controlSocket, 'app.quit').catch(() => undefined), delay(3_000)])
}

export async function launchPoutine(options: { vault?: VaultMode; root?: string; vaultPath?: string; env?: Record<string, string>; allowInvariantViolations?: string[] } = {}): Promise<PoutineApp> {
  assertBuilt()
  const vault = options.vault ?? 'seeded'
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const fakeHome = join(root, 'home')
  const profileDir = join(root, 'profile')
  // `vaultPath`: one person's profile (`root`) opening one of their several vaults (gitlab-multiuser).
  const vaultPath = vault === 'none' ? null : options.vaultPath ?? join(root, 'vault')
  mkdirSync(fakeHome, { recursive: true })
  mkdirSync(join(profileDir, 'userData'), { recursive: true })
  const settingsPath = join(profileDir, 'userData', 'settings.json')
  if (!existsSync(settingsPath)) writeFileSync(settingsPath, `${JSON.stringify(hermeticSettings, null, 2)}\n`)
  if (vaultPath) {
    mkdirSync(vaultPath, { recursive: true })
    if (vault === 'seeded' && readdirSync(vaultPath).length === 0) seedDemoVault(vaultPath)
  }
  const logs: string[] = []
  // Windows needs the control socket to ask for a quit; elsewhere only a caller that wants it sets one.
  const controlSocket = options.env?.POUTINE_TEST_CONTROL_SOCKET ?? (process.platform === 'win32' ? join(root, 'control.sock') : undefined)
  // Its own process group (detached), so the whole tree — main, GPU, renderer, helpers —
  // can be killed at once; every launch is registered so none outlives the run.
  const child: ChildProcess = spawn(electronBinary(), ['.', '--use-mock-keychain'], {
    cwd: repoRoot,
    env: { ...appEnv({ root, fakeHome, profileDir, vaultPath }), ...(controlSocket ? { POUTINE_TEST_CONTROL_SOCKET: controlSocket } : {}), ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  const pid = child.pid ?? 0
  if (pid) registerApp({ pid, root, testTitle: currentTestTitle() })
  const collect = (chunk: Buffer) => logs.push(...chunk.toString('utf8').split('\n').filter(Boolean))
  child.stdout?.on('data', collect)
  child.stderr?.on('data', collect)
  let port: number | null = null
  const portPrinted = child.stderr ? waitForDevToolsPort(child.stderr, { timeoutMs: 60_000 }).then((printed) => { port = printed; allowSpecPort(printed) }) : Promise.reject(new Error('no stderr pipe'))
  portPrinted.catch(() => {})
  const exited = new Promise<void>((resolveExit) => child.once('exit', () => {
    // Main is gone: take any helper it left in its group with it.
    if (pid) {
      killAppNow(pid)
      unregisterApp(pid)
    }
    resolveExit()
  }))

  let browser: Browser | null = null
  let appPage: Page | null = null
  const capture: LaunchedCapture = { label: `app${launchedCaptures.length + 1}-pid${pid}`, logs, profileDir, pageCrashed: false, stopTrace: async () => {} }
  launchedCaptures.push(capture)
  const allowedInvariants = new Set(options.allowInvariantViolations ?? [])
  let invariantsCollected = false
  const close = async () => {
    if (!invariantsCollected) {
      invariantsCollected = true
      const found = await settledInvariantViolations(appPage)
      if (found) collectedInvariantViolations.push(...found.filter((violation) => !allowedInvariants.has(violation.invariant)))
    }
    await capture.stopTrace()
    // A wedged CDP connection must not keep the app alive.
    await Promise.race([browser?.close().catch(() => {}), delay(5_000)])
    if (pid && isProcessAlive(pid) && child.exitCode === null && child.signalCode === null) {
      await requestQuit(pid, controlSocket)
      const killTimer = setTimeout(() => killAppNow(pid), 5_000)
      await Promise.race([exited, delay(15_000)])
      clearTimeout(killTimer)
    }
    if (pid) {
      killAppNow(pid)
      unregisterApp(pid)
    }
  }

  try {
    await Promise.race([
      portPrinted,
      exited.then(() => { throw new Error(`app exited with ${child.exitCode}\n${logs.slice(-20).join('\n')}`) }),
    ]).catch((error: unknown) => {
      if (child.exitCode !== null || child.signalCode !== null) throw error
      const report = writeLaunchFailureReport({ pid, port, root, profileDir, logs })
      throw new Error(`${error instanceof Error ? error.message : String(error)} (the app is still running; its logs, port owner and a stack sample: ${report})\n${logs.slice(-20).join('\n')}`)
    })
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    const connected = browser
    const page = await waitFor('the Poutine window', async () => (
      connected.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().includes('index.html')) ?? null
    ), 30_000)
    appPage = page
    page.on('crash', () => { capture.pageCrashed = true })
    // The window's trace (DOM snapshots and actions; screenshots off, they hold IOSurfaces) is kept
    // only for a failed test: stopTrace writes it to a temp file the fixture copies or drops.
    const context = page.context()
    const traceFile = join(tmpdir(), 'poutine-e2e-traces', `${capture.label}.zip`)
    const started = await context.tracing.start({ snapshots: true, screenshots: false, sources: false }).then(() => true, (error: unknown) => { logs.push(`harness: tracing did not start: ${String(error)}`); return false })
    let traceStopped = !started
    capture.stopTrace = async () => {
      if (traceStopped) return
      traceStopped = true
      mkdirSync(dirname(traceFile), { recursive: true })
      const stopped = await Promise.race([context.tracing.stop({ path: traceFile }).then(() => true, () => false), delay(10_000).then(() => false)])
      if (stopped) capture.traceFile = traceFile
    }
    const rendererErrors: string[] = []
    page.on('console', (message) => { if (message.type() === 'error') rendererErrors.push(`console: ${message.text()} (${message.location().url})`) })
    page.on('pageerror', (error) => rendererErrors.push(`pageerror: ${error.stack ?? error.message}`))
    page.setDefaultTimeout(15_000)
    await page.waitForLoadState('domcontentloaded')
    // The window is usable once the workspace has opened (the sidebar is disabled until then): wait on the shell's own signal, not on the first click.
    if (vaultPath) await page.locator('.app-shell[data-workspace-ready="true"]').waitFor({ state: 'attached', timeout: 60_000 })
    return {
      page,
      pid: child.pid ?? 0,
      root,
      fakeHome,
      profileDir,
      vaultPath,
      unguardedProfileDir: join(fakeHome, 'Library', 'Application Support', 'Poutine'),
      logs,
      rendererErrors,
      externalOpens: () => readExternalOpens(root),
      invariantViolations: async () => await settledInvariantViolations(page) ?? [],
      nativeDialogs: () => readNativeDialogs(root),
      close,
      requestQuit: () => requestQuit(child.pid ?? 0, controlSocket),
      openPages: async () => {
        if (port === null) return []
        const attach = async () => {
          const connected = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
          browser = connected
          return connected
        }
        let connected = browser?.isConnected() ? browser : await attach()
        const open = devToolsPages(connected)
        // Playwright marks the target crashed and never reuses it. Electron reloads that same target, so the browser connection staying up is not enough.
        if (!await everyPageCrashed(open)) return open
        await connected.close().catch(() => {})
        connected = await attach()
        return devToolsPages(connected)
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * What threw behind an error notice (S31f): each notice's heading, message and ref, the vault's
 * runtime debug log lines that carry that ref (the error's message and stack), and the window's
 * console and page errors. '' when the screen shows no notice and nothing was logged.
 */
export async function errorNoticeReport(app: Pick<PoutineApp, 'page' | 'vaultPath' | 'rendererErrors'>): Promise<string> {
  const notices = await app.page.locator('.error-notice').evaluateAll((elements) => elements.map((element) => ({
    text: (element as HTMLElement).innerText.replace(/\s+/gu, ' ').trim(),
    ref: element.querySelector('.error-notice-ref')?.textContent?.replace(/^\s*Ref\s+/u, '').trim() || null,
  }))).catch((error: unknown) => [{ text: `(could not read the notices: ${error instanceof Error ? error.message : String(error)})`, ref: null }])
  if (notices.length === 0 && app.rendererErrors.length === 0) return ''
  const logPath = app.vaultPath ? join(app.vaultPath, runtimeDebugLogRelativePath) : null
  const logLines = logPath && existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n') : []
  const sections = notices.map((notice) => {
    const logged = notice.ref ? logLines.filter((line) => line.includes(notice.ref!)) : []
    return [`notice: ${notice.text}`, ...(notice.ref ? [logged.length ? logged.map((line) => `  log: ${line.slice(0, 2_000)}`).join('\n') : `  log: no ${runtimeDebugLogRelativePath} line has ${notice.ref}`] : [])].join('\n')
  })
  const errors = app.rendererErrors.slice(-20).map((line) => `  ${line.slice(0, 2_000)}`)
  return ['== error notices', ...sections, `== renderer errors (${app.rendererErrors.length})`, ...errors].join('\n')
}

/** Every file under `dir` (relative paths), or [] when it does not exist. */
export function listFilesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  const files: string[] = []
  const visit = (current: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name)
      if (statSync(path).isDirectory()) visit(path)
      else files.push(relative(dir, path))
    }
  }
  visit(dir)
  return files.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/**
 * Files under the fake home's Application Support that belong to Poutine (any case —
 * `npm run dev` names the app "poutine" and APFS is case-insensitive), relative to the
 * fake home. A temp-profile run must leave this empty.
 */
/**
 * Rows of a query over the app's device index (the desktop's only index: `userData/index-v<N>.sqlite`
 * in the temp profile; the newest version there). Opened beside the running service (WAL) or
 * after the app closed; null when the profile holds no index yet.
 */
export function deviceIndexRows(app: Pick<PoutineApp, 'profileDir'>, sql: string, params: Array<string | number> = []): Array<Record<string, unknown>> | null {
  const folder = join(app.profileDir, 'userData')
  const files = existsSync(folder) ? readdirSync(folder).filter((name) => /^index-v\d+\.sqlite$/u.test(name)).sort((a, b) => Number(/\d+/u.exec(b)?.[0]) - Number(/\d+/u.exec(a)?.[0])) : []
  if (!files[0]) return null
  const db = new DatabaseSync(join(folder, files[0]))
  try {
    return db.prepare(sql).all(...params) as Array<Record<string, unknown>>
  } catch {
    return null
  } finally {
    db.close()
  }
}

export function realProfileWrites(app: Pick<PoutineApp, 'fakeHome'>): string[] {
  const appSupport = join(app.fakeHome, 'Library', 'Application Support')
  if (!existsSync(appSupport)) return []
  return readdirSync(appSupport)
    .filter((name) => name.toLowerCase().startsWith('poutine'))
    .flatMap((name) => {
      const dir = join(appSupport, name)
      const files = statSync(dir).isDirectory() ? listFilesUnder(dir).map((file) => join(name, file)) : ['']
      return (files.length > 0 ? files : ['']).map((file) => slashPath(relative(app.fakeHome, join(appSupport, file))))
    })
    .sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/** The button of the first list row whose accessible name (the whole row's text) matches. */
export function listRowButton(page: Page, name: RegExp): Locator {
  // A project tree row is a treeitem (A7), every other list row a button.
  return page.getByRole('button', { name }).or(page.getByRole('treeitem', { name })).and(page.locator('.dock-row')).first()
}

/**
 * Click a list row on its TITLE. A row's centre can sit on one of its own chips (person,
 * project, vault), which opens that object instead — how far the chips reach depends on the
 * window width (final gate: "Garden kickoff call" opened "Alex Example" once test windows were
 * on a wider display). The row is one `.dock-row` button (A11-2) holding its title, so the click
 * goes to the title's start inside it.
 */
export async function clickListRowTitle(row: Locator, options: { button?: 'left' | 'right' } = {}) {
  const title = row.locator('.dock-row-title').first()
  await title.waitFor()
  const box = await title.boundingBox()
  if (!box) throw new Error('The list row title has no box')
  await title.click({ button: options.button, position: { x: Math.min(box.width / 2, 12), y: box.height / 2 } })
}

/** Open an object from a list by clicking its row's title (clickListRowTitle). */
export async function openListRow(page: Page, title: string) {
  await clickListRowTitle(listRowButton(page, new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u')))
}

/** Poutine answering the test control socket (electron/testControl.ts) at `<root>/control.sock`.
 *  A caller that must seed the root first passes it; otherwise this makes a new temp root. */
export async function launchWithControlSocket(options: { vault?: VaultMode; root?: string; env?: Record<string, string> } = {}): Promise<{ app: PoutineApp; socket: string }> {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const socket = join(root, 'control.sock')
  return { socket, app: await launchPoutine({ vault: options.vault ?? 'seeded', root, env: { ...options.env, POUTINE_TEST_CONTROL_SOCKET: socket } }) }
}

/** One request over the app's test control socket (electron/testControl.ts). */
export function testControl<T>(socket: string, command: string, args: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const client = connect(controlListenPath(socket))
    let buffer = ''
    client.setEncoding('utf8')
    client.on('data', (chunk: string) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      const reply = JSON.parse(buffer.slice(0, newline)) as { ok: boolean; value?: T; reason?: string }
      client.end()
      if (reply.ok) resolve(reply.value as T)
      else reject(new Error(`test control ${command}: ${reply.reason ?? 'failed'}`))
    })
    client.on('error', reject)
    client.write(`${JSON.stringify({ id: 1, command, args })}\n`)
  })
}

/**
 * A peer sync's commit of `paths` into a running app's vault, the way the LAN helper makes it:
 * under the vault's repo write lock (SYNC-3) and of exactly those paths. A bare `git add` +
 * `git commit` races the app's own boot commit (project/project_inbox.toml, settings.yaml):
 * under load it fails on the app's index.lock, or sweeps the files the app has staged into the
 * peer commit, which the save-commit invariant then reports as never committed (S31f).
 */
export async function commitAsPeer(vault: string, paths: string[], message = 'Sync from peer') {
  await withRepoWriteLock(vault, async () => {
    for (const args of [['add', '--', ...paths], ['-c', 'user.name=Peer', '-c', 'user.email=peer@poutine.local', 'commit', '-q', '-m', message, '--', ...paths]]) {
      const result = await runGit(vault, args)
      if (result.code !== 0) throw new Error(result.stderr)
    }
  })
}

export function removeTempRoot(app: Pick<PoutineApp, 'root'>) {
  // Windows refuses to delete a file a just-ended process still holds for a moment.
  if (process.env.POUTINE_E2E_KEEP !== '1') rmSync(app.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
}

/**
 * The sidebar's Learn button. Its name is "Learn" until the due-card count loads and "Learn (N)" after,
 * so a test that races the count (a relaunch has it at once) must match both.
 */
export function learnSidebarButton(page: Page) {
  return page.getByRole('button', { name: /^Learn(?: \(\d+\))?$/i }).first()
}
