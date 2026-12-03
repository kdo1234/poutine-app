/**
 * Shared setup for the tests that run REAL sandboxed Python
 * (electron/sandboxEscape.test.ts, electron/sandboxSidecar.test.ts).
 *
 * - builds + signs PoutineSandboxHelper (skipped when its inputs hash is unchanged; scripts/build-sandbox-helper.mjs --if-changed)
 * - provisions the pinned runtime from sandbox/runtime-lock.json into a temp
 *   test profile's components root ($TMPDIR/poutine-sandbox-test-profile/components, or
 *   $POUTINE_SANDBOX_TEST_RUNTIME_DIR) — a real, checksum-verified download
 *   the first time, reused afterwards; never the real app profile
 *
 * Returns a skip reason instead when that is impossible (not macOS, no Swift
 * toolchain, offline with no cached runtime, or POUTINE_SANDBOX_INTEGRATION=0).
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import runtimeLock from '../../sandbox/runtime-lock.json' with { type: 'json' }
import { removeTreeSync } from '../atomicWrite'
import { sandboxedLaunchSpec, type SandboxLauncher, type SandboxLaunchSpec, type SandboxLimits } from '../sandboxBroker'
import { linuxAgentLaunchSpec } from '../platform/linux/agentLaunch'
import {
  installedPythonRuntime,
  installPythonRuntime,
  pythonRuntimeArch,
  type PythonRuntimeLock,
} from '../components/pythonRuntime'
import { defaultDownloadHosts } from '../components/componentSources'
import { allowSocketDial } from '../../src/test/socketGuard'
import { errorMessage } from '../../src/domain/errors.ts'
import { hostPlatform } from '../platform/host'
import { linuxBubblewrapPath, linuxBubblewrapReady } from '../platform/linux/confine'
import { linuxPythonRuntimeLock } from '../platform/linux/components'
import { nowMs } from '../../src/domain/dateKeys'

const repoRoot = join(__dirname, '..', '..')
const sandboxTestHelperPath = join(repoRoot, 'mac', 'SandboxHelper', '.build', 'release', 'PoutineSandboxHelper')
const sandboxAgentDir = join(repoRoot, 'sandbox')

/**
 * The pinned runtime comes from the default download hosts. The install runs at a test file's top level, outside any
 * test, so its dial must be opted in (NET-GUARD); otherwise the guard refuses it, the install fails into a skip, and
 * the refusal is blamed on whichever unrelated test a reused worker runs next. The opt-in is cleared after the file's
 * first test.
 */
export function allowSandboxRuntimeDownload(): void {
  for (const host of defaultDownloadHosts) allowSocketDial(`${host}:*`)
}

export type SandboxTestEnvironment = { launcher: SandboxLauncher; skip?: undefined } | { skip: string; launcher?: undefined }

async function withSetupLock<T>(baseDir: string, work: () => Promise<T>): Promise<T> {
  mkdirSync(baseDir, { recursive: true })
  const lockDir = join(baseDir, '..', '.setup-lock')
  const deadline = nowMs() + 15 * 60_000
  while (true) {
    try {
      mkdirSync(lockDir)
      break
    } catch {
      try {
        if (nowMs() - statSync(lockDir).mtimeMs > 20 * 60_000) removeTreeSync(lockDir)
      } catch {
        // best-effort: a lock directory raced with the owner releasing it
      }
      if (nowMs() > deadline) throw new Error('Timed out waiting for another test worker to set up the sandbox runtime.')
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  try {
    return await work()
  } finally {
    removeTreeSync(lockDir)
  }
}

/** Linux's launcher is bubblewrap itself; `helper` names it. */
async function linuxSandboxTestEnvironment(): Promise<SandboxTestEnvironment> {
  if (!linuxBubblewrapReady()) return { skip: `bubblewrap is not installed (${linuxBubblewrapPath})` }
  const arch = pythonRuntimeArch()
  if (!arch) return { skip: `unsupported architecture ${process.arch}` }
  return withSetupLock(sandboxTestRuntimeDir(), async () => {
    const installed = await testPythonRuntime(sandboxTestRuntimeDir(), linuxPythonRuntimeLock, arch)
    if (typeof installed === 'string') return { skip: installed }
    return { launcher: { helper: linuxBubblewrapPath, pythonDir: installed.pythonDir, python: installed.python, agentDir: sandboxAgentDir } }
  })
}

// A stable cache, not tmpdir(): a gate or test run points TMPDIR at its own folder and removes it at the end
// (scripts/lib/runTempRoot.mjs), so a tmpdir cache would download the pinned runtime again on every run.
function sandboxTestRuntimeDir() {
  return process.env.POUTINE_SANDBOX_TEST_RUNTIME_DIR || join(process.env.POUTINE_CACHE_DIR ?? join(homedir(), '.cache', 'poutine'), 'sandbox-test-profile', 'components')
}

/** The pinned runtime, installed once; or why it is not available. */
async function testPythonRuntime(root: string, lock: PythonRuntimeLock, arch: NonNullable<ReturnType<typeof pythonRuntimeArch>>) {
  const found = installedPythonRuntime(root, lock, arch)
  if (found) return found
  try {
    allowSandboxRuntimeDownload()
    return await installPythonRuntime({ root, lock, arch })
  } catch (error) {
    return `the pinned Python runtime is not available (${errorMessage(error)})`
  }
}

export async function sandboxTestEnvironment(): Promise<SandboxTestEnvironment> {
  if (hostPlatform() !== 'darwin' && hostPlatform() !== 'linux') return { skip: 'sandboxed agents run on macOS and Linux' }
  if (process.env.POUTINE_SANDBOX_INTEGRATION === '0') return { skip: 'POUTINE_SANDBOX_INTEGRATION=0' }
  if (hostPlatform() === 'linux') return linuxSandboxTestEnvironment()
  const arch = pythonRuntimeArch()
  if (!arch) return { skip: `unsupported architecture ${process.arch}` }
  const baseDir = sandboxTestRuntimeDir()
  return withSetupLock(baseDir, async () => {
    try {
      execFileSync(process.execPath, [join(repoRoot, 'scripts', 'build-sandbox-helper.mjs'), '--quiet', '--if-changed'], { stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (error) {
      return { skip: `could not build the sandbox helper: ${errorMessage(error)}` }
    }
    const runtime = await testPythonRuntime(baseDir, runtimeLock, arch)
    if (typeof runtime === 'string') return { skip: runtime }
    return { launcher: { helper: sandboxTestHelperPath, pythonDir: runtime.pythonDir, python: runtime.python, agentDir: sandboxAgentDir } }
  })
}

/** The launch production makes on this system, for the escape and sidecar tests. */
export function sandboxTestLaunch(
  launcher: SandboxLauncher,
  options: { scratchDir: string; token: string; runId: string; limits?: SandboxLimits; programArgs?: string[] },
): SandboxLaunchSpec {
  return hostPlatform() === 'linux' ? linuxAgentLaunchSpec(launcher, options) : sandboxedLaunchSpec(launcher, options)
}
