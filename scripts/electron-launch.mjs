// Entry for `electron .`. package.json "main" points here so a stale out/ bundle
// is rebuilt before the app starts. npm run dev uses electron-vite and does not
// load this file. Tests import electronBundleStale and do not launch Electron.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hostPlatform } from '../electron/platform/host.ts'

const sourceDirectories = ['electron', 'src', 'shared']
const sourceFiles = ['electron.vite.config.ts', 'index.html', 'package.json', 'sandbox/runtime-lock.json', 'components/locks/mlx-lm.lock.json', 'components/locks/mlx-whisper.lock.json', 'components/locks/mlx-audio.lock.json', 'components/locks/huggingface-weights.lock.json']

function skipDirectory(name) {
  return name === 'node_modules' || name === 'out' || name === 'dist' || name === '.git'
}

/** Newest mtime under path. Symlinks are not followed. */
export function newestMtimeMs(path) {
  let newest = 0
  const stack = [path]
  while (stack.length > 0) {
    const current = stack.pop()
    let info
    try {
      info = lstatSync(current)
    } catch {
      // best-effort: a path that cannot be stated is skipped
      continue
    }
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      let names = []
      try {
        names = readdirSync(current)
      } catch {
        // best-effort: a directory that cannot be listed is skipped
        continue
      }
      for (const name of names) {
        if (skipDirectory(name)) continue
        stack.push(join(current, name))
      }
      continue
    }
    if (info.mtimeMs > newest) newest = info.mtimeMs
  }
  return newest
}

/** True when out/main/main.js or dist/index.html is missing or older than a source. */
export function electronBundleStale(rootDir) {
  const bundle = join(rootDir, 'out', 'main', 'main.js')
  const renderer = join(rootDir, 'dist', 'index.html')
  if (!existsSync(bundle) || !existsSync(renderer)) return true
  const built = Math.min(statSync(bundle).mtimeMs, statSync(renderer).mtimeMs)
  for (const file of sourceFiles) {
    const path = join(rootDir, file)
    if (existsSync(path) && statSync(path).mtimeMs > built) return true
  }
  for (const directory of sourceDirectories) {
    const path = join(rootDir, directory)
    if (existsSync(path) && newestMtimeMs(path) > built) return true
  }
  return false
}

function runChild(command, args, rootDir, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: rootDir, stdio: 'inherit', env })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} exited ${code}`))
    })
  })
}

/** Node runs the electron-vite CLI. The npm shim in `.bin` is not a Windows program. */
export function electronViteBuildCommand(rootDir, execPath = process.execPath) {
  return [execPath, join(rootDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build']
}

export function rebuildElectronBundle(rootDir) {
  const [command, ...args] = electronViteBuildCommand(rootDir)
  return runChild(command, args, rootDir)
}

/**
 * The command that runs `argv` while holding this checkout's build lock (BSD `lockf`, macOS), so two
 * apps that both find the bundle stale never run two electron-vite builds into the same out/ and
 * dist/ (ENOTEMPTY on dist/learn-audio). The kernel drops the lock with its owner, so a killed
 * build leaves nothing to clean up. Other platforms run the command as it is.
 */
export function electronBuildLockCommand(rootDir, argv, platform = hostPlatform()) {
  if (platform !== 'darwin') return argv
  const name = `poutine-electron-build-${createHash('sha256').update(rootDir).digest('hex').slice(0, 12)}.lock`
  return ['lockf', '-k', join(tmpdir(), name), ...argv]
}

/**
 * Rebuilds in a child that holds the lock and re-checks staleness once it has it: an app that
 * waited finds the bundle fresh and does not build again (`--build-if-stale` below).
 */
export function rebuildStaleElectronBundle(rootDir) {
  const [command, ...args] = electronBuildLockCommand(rootDir, [process.execPath, fileURLToPath(import.meta.url), '--build-if-stale'])
  return runChild(command, args, rootDir, { ...process.env, ELECTRON_RUN_AS_NODE: '1' })
}

/**
 * `electron .` sets `process.defaultApp`. A packaged app does not, and the
 * asar has no electron-vite binary, so it loads the built main as it is.
 */
export function shouldRebuildElectronBundle(defaultApp) {
  return defaultApp === true
}

export async function launchBuiltMain(rootDir, options = {}) {
  const rebuild = options.rebuild ?? shouldRebuildElectronBundle(process.defaultApp)
  if (rebuild && electronBundleStale(rootDir)) await rebuildStaleElectronBundle(rootDir)
  await import(pathToFileURL(join(rootDir, 'out', 'main', 'main.js')).href)
}

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..')
if (process.argv[2] === '--build-if-stale') {
  if (electronBundleStale(rootDir)) await rebuildElectronBundle(rootDir)
} else if (process.versions.electron != null) {
  await launchBuiltMain(rootDir)
}
