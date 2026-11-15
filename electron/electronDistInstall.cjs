/**
 * Idempotent Electron dist install. Only `node electron/electronDistInstall.cjs`
 * (deps:rebuild) edits node_modules/electron/install.js. A call with no path does not:
 * the vitest setup uses that, and a test passes a stand-in path in a temp directory.
 * A repeated or concurrent create of Electron.app/Contents succeeds when that directory
 * already exists. The native extractor's create_dir does not: it fails with
 * "File exists (os error 17)". Callers take one lock, and that error is success when
 * the directory (and, once the other writer finishes, the executable) is already there.
 * Nothing outside this package's dist/Electron.app is deleted.
 *
 * Process start and liveness go through processSupervisor. Directory create, writes,
 * and deletes go through atomicWrite. The real path check goes through vaultPathTrust.
 */
require('../scripts/lib/tsImportHooks.mjs')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const fileExistsOsError = 'File exists (os error 17)'
const childEnvFlag = 'POUTINE_ELECTRON_INSTALL_CHILD'
const delegateMarker = 'POUTINE_ELECTRON_INSTALL_CHILD'

function files() {
  return require('./atomicWrite.ts')
}

function installPreamble() {
  return [
    'if (' + 'process[' + '"env"][' + JSON.stringify(childEnvFlag) + '] !== "1") {',
    '  try {',
    "    require(require('node:path').join(__dirname, '..', '..', 'electron', 'electronDistInstall.cjs')).delegateInstallAndExit(__dirname)",
    '  } catch (error) {',
    "    if (!error || error.code !== 'MODULE_NOT_FOUND') throw error",
    '  }',
    '}',
    '',
  ].join('\n')
}

/** Creates `dir` and every missing parent. An existing directory is success. */
function createDirectory(dir) {
  files().ensurePrivateDirectory(dir)
}

function fileExistsFailure(text) {
  return typeof text === 'string' && text.includes(fileExistsOsError)
}

function platformExecutablePath() {
  // APP-3: the host value comes from hostPlatform. The env vars are cross-compile inputs.
  const { hostPlatform } = require('./platform/host.ts')
  const platform = process.env.ELECTRON_INSTALL_PLATFORM || process.env.npm_config_platform || hostPlatform()
  switch (platform) {
    case 'mas':
    case 'darwin':
      return 'Electron.app/Contents/MacOS/Electron'
    case 'freebsd':
    case 'openbsd':
    case 'linux':
      return 'electron'
    case 'win32':
      return 'electron.exe'
    default:
      throw new Error(`Electron builds are not available on platform: ${platform}`)
  }
}

function executablePath(electronDir, platformPath) {
  return join(electronDir, 'dist', platformPath)
}

function isInstalled(electronDir, version, platformPath) {
  try {
    if (readFileSync(join(electronDir, 'dist', 'version'), 'utf8').replace(/^v/, '') !== version) return false
    if (readFileSync(join(electronDir, 'path.txt'), 'utf8') !== platformPath) return false
  } catch {
    // best-effort: a missing version or path file means the dist is not installed
    return false
  }
  return existsSync(executablePath(electronDir, platformPath))
}

function markInstalled(electronDir, version, platformPath) {
  const { ensurePrivateDirectory, writeFileAtomicSync } = files()
  ensurePrivateDirectory(join(electronDir, 'dist'))
  writeFileAtomicSync(join(electronDir, 'dist', 'version'), version, { mode: 0o644 })
  writeFileAtomicSync(join(electronDir, 'path.txt'), platformPath, { mode: 0o644 })
}

/** Electron.app under this package, or null when the path is missing or points outside it. */
function partialAppInside(electronDir) {
  const app = join(electronDir, 'dist', 'Electron.app')
  if (!existsSync(app)) return null
  try {
    const { realpathOfNearestExistingSync } = require('./vaultPathTrust.ts')
    const { pathIsStrictlyInsideRoot } = require('./security.ts')
    const root = realpathOfNearestExistingSync(electronDir)
    const target = realpathOfNearestExistingSync(app)
    if (!pathIsStrictlyInsideRoot(root, target)) return null
    return app
  } catch {
    // best-effort: a path that cannot be resolved is not inside this package
    return null
  }
}

function holderAlive(lockDir, waitedMs) {
  try {
    const pid = Number(readFileSync(join(lockDir, 'pid'), 'utf8'))
    if (!Number.isInteger(pid) || pid <= 0) return waitedMs < 2000
    const { processExists } = require('./processSupervisor.ts')
    return processExists(pid)
  } catch (error) {
    if (error && error.code === 'ENOENT') return waitedMs < 2000
    if (error && error.code === 'EPERM') return true
    throw error
  }
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function acquireInstallLock(lockDir, timeoutMs) {
  const { claimDirectorySync, createExclusiveSync, removeTreeSync } = files()
  let waitedMs = 0
  for (;;) {
    try {
      claimDirectorySync(lockDir)
      createExclusiveSync(join(lockDir, 'pid'), String(process.pid))
      return
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error
      if (!holderAlive(lockDir, waitedMs)) {
        removeTreeSync(lockDir)
        continue
      }
      if (waitedMs > timeoutMs) throw new Error(`electron install lock timed out: ${lockDir}`)
      sleepMs(20)
      waitedMs += 20
    }
  }
}

function releaseInstallLock(lockDir) {
  files().removeTreeSync(lockDir)
}

/**
 * One install of `electronDir`. `run` returns `{ status, stderr }` like a child process.
 * Status 0, or "File exists" once the executable is present, is success. A partial
 * Electron.app inside this package is removed once and the install is tried again.
 */
function completeElectronInstall({ electronDir, version, platformPath, run, timeoutMs = 180_000 }) {
  const lockDir = join(electronDir, '.install.lock')
  acquireInstallLock(lockDir, timeoutMs)
  try {
    if (isInstalled(electronDir, version, platformPath)) return 0
    const finish = (result) => {
      if (result.status === 0) return 0
      const stderr = `${result.stderr ?? ''}`
      if (fileExistsFailure(stderr) && existsSync(executablePath(electronDir, platformPath))) {
        markInstalled(electronDir, version, platformPath)
        return 0
      }
      return null
    }
    const first = run()
    const firstCode = finish(first)
    if (firstCode !== null) return firstCode
    if (!fileExistsFailure(`${first.stderr ?? ''}`)) return first.status ?? 1
    const app = partialAppInside(electronDir)
    if (app) files().removeTreeSync(app)
    const second = run()
    const secondCode = finish(second)
    if (secondCode !== null) return secondCode
    return second.status ?? 1
  } finally {
    releaseInstallLock(lockDir)
  }
}

function runChildInstall(installJs) {
  const { runProcessSync } = require('./processSupervisor.ts')
  const result = runProcessSync(process.execPath, [installJs], {
    env: { ...process.env, [childEnvFlag]: '1' },
  })
  if (result.stderr) process.stderr.write(result.stderr)
  return { status: result.status, stderr: result.stderr }
}

function delegateInstallAndExit(electronDir) {
  const { launchSeam } = require('./devOnlyEnv.ts')
  if (launchSeam(process.env, childEnvFlag) === '1') return
  if (!existsSync(join(electronDir, 'package.json'))) {
    console.error(`electron package is missing: ${electronDir}`)
    process.exit(1)
  }
  const version = JSON.parse(readFileSync(join(electronDir, 'package.json'), 'utf8')).version
  const platformPath = platformExecutablePath()
  const code = completeElectronInstall({
    electronDir,
    version,
    platformPath,
    run: () => runChildInstall(join(electronDir, 'install.js')),
  })
  process.exit(code)
}

function packagedElectronInstallJs() {
  return join(process.cwd(), 'node_modules', 'electron', 'install.js')
}

/** Inserts the delegate preamble into `installJs` once. No path, or a missing file, is a no-op. */
function ensureDelegatingElectronInstall(installJs) {
  // TEST-WAITS: the vitest setup calls this with no path. That must not select the packaged file.
  if (typeof installJs !== 'string' || installJs.length === 0) return false
  if (require.main !== module && installJs === packagedElectronInstallJs()) {
    throw new Error('refusing to patch node_modules/electron/install.js outside the deps:rebuild command')
  }
  if (!existsSync(installJs)) return false
  const text = readFileSync(installJs, 'utf8')
  if (text.includes(delegateMarker)) return false
  const preamble = installPreamble()
  const next = text.startsWith('#!')
    ? text.replace(/^#![^\n]*\n/u, (shebang) => `${shebang}${preamble}`)
    : `${preamble}${text}`
  files().writeFileAtomicSync(installJs, next, { mode: 0o644, preserveMode: true })
  return true
}

if (require.main === module) {
  const electronDir = join(process.cwd(), 'node_modules', 'electron')
  ensureDelegatingElectronInstall(packagedElectronInstallJs())
  delegateInstallAndExit(electronDir)
}

module.exports = {
  createDirectory,
  completeElectronInstall,
  ensureDelegatingElectronInstall,
  delegateInstallAndExit,
  fileExistsOsError,
  partialAppInside,
}
