/**
 * The Python runtime component (`python-runtime`; docs/sandboxed-agents-design.md):
 * the pinned standalone CPython build and the locked wheel set from
 * sandbox/runtime-lock.json, run by sandboxed agents and the Learn kernel.
 *
 * Installing downloads every artifact through the owner's one download function
 * (CPython from the Generic downloads source, wheels from the PyPI source; both
 * Default unless a mirror is set), verifies each sha256 while it streams, extracts
 * CPython with /usr/bin/tar, installs the wheels OFFLINE (pip --no-index --no-deps,
 * from the verified files only), removes pip so the package set stays fixed,
 * smoke-imports the packages, and swaps the result in as
 * <components root>/<component id>/<lock id>/. Nothing depends on Homebrew, uv or
 * the user's shell PATH. Every Python component installs this way from its own lock:
 * python-runtime (sandbox/runtime-lock.json) and the MLX runtimes
 * (electron/components/pythonComponents.ts).
 */
import { createHash } from 'node:crypto'
import { featureOwner } from '../platform/owner'
import { windowsPythonArchiveExtract } from '../platform/win32/pythonExtract'
import { linuxPythonArchiveExtract } from '../platform/linux/pythonExtract'
import { hostPlatform } from '../platform/host'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ComponentInstallProgress } from '../../src/domain/componentInstallState'
import { ComponentError } from './componentErrors'
import {
  createStaging,
  downloadProgress,
  downloadVerified,
  installedComponent,
  readComponentText,
  removeInsideRoot,
  runInstallTool,
  swapInComponent,
  type ComponentFetch,
  type DownloadOptions,
} from './componentInstaller'
import { genericDownloadUrl, pypiArtifactUrl, type ComponentSources, type SourceAuth } from './componentSources'
import { errorMessage, isAbortError } from '../../src/domain/errors.ts'

export const pythonRuntimeComponentId = 'python-runtime'

export type PythonRuntimeArch = 'arm64' | 'x64'

export type PythonRuntimeArtifact = { filename: string; url: string; sha256: string; size: number }

export type PythonRuntimeLock = {
  python: { version: string; release: string; artifacts: Partial<Record<PythonRuntimeArch, PythonRuntimeArtifact>> }
  packages: Array<{ name: string; version: string; artifacts: Partial<Record<PythonRuntimeArch, PythonRuntimeArtifact>> }>
  /** Modules imported after install to prove the set works. */
  verifyImports?: string[]
}

export type InstalledPythonRuntime = {
  lockId: string
  dir: string
  /** The CPython prefix: the sandbox's read+exec root. */
  pythonDir: string
  python: string
  pythonVersion: string
}

export type PythonArchiveExtract = { command: string; args: string[]; python?: string } | null

/** The Mac archive layout. A Windows extract names its own binary instead. */
const macPythonBinary = join('python', 'bin', 'python3')

/** Mac extract is /usr/bin/tar. */
function macPythonArchiveExtract(archive: string, dest: string): PythonArchiveExtract {
  return { command: '/usr/bin/tar', args: ['-xzf', archive, '-C', dest] }
}

export function pythonArchiveExtract(platform: NodeJS.Platform, archive: string, dest: string): PythonArchiveExtract {
  const extract = featureOwner(platform, { darwin: macPythonArchiveExtract, win32: windowsPythonArchiveExtract, linux: linuxPythonArchiveExtract })
  return extract ? extract(archive, dest) : null
}

export function pythonRuntimeArch(arch: string = process.arch): PythonRuntimeArch | null {
  return arch === 'arm64' || arch === 'x64' ? arch : null
}

/** Content id of the lock for one arch (the installed version): any edit to the lock is an update. */
export function pythonRuntimeLockId(lock: PythonRuntimeLock, arch: PythonRuntimeArch): string {
  const canonical = JSON.stringify({
    python: [lock.python.version, lock.python.release, lock.python.artifacts[arch]?.sha256 ?? null],
    packages: lock.packages.map((pkg) => [pkg.name, pkg.version, pkg.artifacts[arch]?.sha256 ?? null]),
    verify: lock.verifyImports ?? [],
  })
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

/** Why this Mac cannot install the pinned runtime, or null. */
export function pythonRuntimeUnsupportedReason(lock: PythonRuntimeLock, arch: PythonRuntimeArch | null): string | null {
  if (!arch) return `The Python runtime has no build for ${process.arch}.`
  if (!lock.python.artifacts[arch]) return `The Python runtime has no ${arch} build of Python.`
  const missing = lock.packages.find((pkg) => !pkg.artifacts[arch])
  return missing ? `The Python runtime has no ${arch} build of ${missing.name}.` : null
}

export function pythonRuntimeDownloadBytes(lock: PythonRuntimeLock, arch: PythonRuntimeArch | null): number {
  if (!arch) return 0
  return [lock.python.artifacts[arch], ...lock.packages.map((pkg) => pkg.artifacts[arch])].reduce((sum, artifact) => sum + (artifact?.size ?? 0), 0)
}

function runtimePaths(dir: string) {
  const pythonRelative = pythonArchiveExtract(hostPlatform(), '', '')?.python ?? macPythonBinary
  const pythonDir = join(dir, 'python')
  return { pythonDir, python: join(dir, pythonRelative) }
}

/** The installed version's lock id when its python binary is present (any version, current or not). */
function installedPythonRuntimeVersion(root: string, componentId = pythonRuntimeComponentId): string | null {
  const installed = installedComponent(root, componentId)
  return installed && existsSync(runtimePaths(installed.dir).python) ? installed.version : null
}

/** The runtime pinned by `lock`, when that exact version is installed. */
export function installedPythonRuntime(root: string, lock: PythonRuntimeLock, arch: PythonRuntimeArch, componentId = pythonRuntimeComponentId): InstalledPythonRuntime | null {
  const lockId = pythonRuntimeLockId(lock, arch)
  if (installedPythonRuntimeVersion(root, componentId) !== lockId) return null
  const dir = join(root, componentId, lockId)
  return { lockId, dir, ...runtimePaths(dir), pythonVersion: lock.python.version }
}

/** Removes pip (and its launchers) so nothing can install packages later. */
async function stripPackageManager(staging: string, pythonDir: string) {
  const bin = join(pythonDir, 'bin')
  for (const entry of existsSync(bin) ? readdirSync(bin) : []) {
    if (/^pip(\d+(\.\d+)?)?$/u.test(entry)) await removeInsideRoot(staging, join(bin, entry))
  }
  const lib = join(pythonDir, 'lib')
  for (const version of existsSync(lib) ? readdirSync(lib).filter((entry) => entry.startsWith('python3')) : []) {
    const sitePackages = join(lib, version, 'site-packages')
    for (const entry of existsSync(sitePackages) ? readdirSync(sitePackages) : []) {
      if (entry === 'pip' || /^pip-.*\.dist-info$/u.test(entry)) await removeInsideRoot(staging, join(sitePackages, entry))
    }
  }
}

export type InstallPythonRuntimeOptions = {
  /** userData/components (a temp profile's in tests and `npm run dev:temp`). */
  root: string
  lock: PythonRuntimeLock
  arch: PythonRuntimeArch
  /** Which Python component this lock installs (default python-runtime) and its name in messages. */
  componentId?: string
  label?: string
  sources?: ComponentSources
  /** The token for a custom source, bound to its origin (componentSourceAuth). */
  auth?: (ecosystem: 'pypi' | 'generic') => Promise<SourceAuth | null>
  signal?: AbortSignal
  onProgress?: (progress: ComponentInstallProgress) => void
  fetchImpl?: ComponentFetch
  /** Tests only: allow plain http to a loopback server for the lock's own URLs. */
  allowHttpLoopback?: boolean
}

export async function installPythonRuntime(options: InstallPythonRuntimeOptions): Promise<InstalledPythonRuntime> {
  const { root, lock, arch, signal } = options
  const componentId = options.componentId ?? pythonRuntimeComponentId
  const label = options.label ?? 'the Python runtime'
  const unsupported = pythonRuntimeUnsupportedReason(lock, arch)
  if (unsupported) throw new ComponentError('unsupported', unsupported)
  const python = lock.python.artifacts[arch]!
  const wheels = lock.packages.map((pkg) => ({ name: pkg.name, artifact: pkg.artifacts[arch]! }))
  const sources = options.sources ?? {}
  const lockId = pythonRuntimeLockId(lock, arch)
  const transport = (ecosystem: 'pypi' | 'generic', auth: SourceAuth | null): DownloadOptions => ({
    fetchImpl: options.fetchImpl ?? fetch,
    auth,
    ...(signal ? { signal } : {}),
    // A custom source was validated as https or loopback http (componentSources.customSourceUrl).
    allowHttpLoopback: Boolean(options.allowHttpLoopback || sources[ecosystem]),
  })
  const staging = createStaging(root, componentId, 'downloads')
  const downloads = join(staging, 'downloads')
  const progress = downloadProgress(pythonRuntimeDownloadBytes(lock, arch), options.onProgress)
  const env = { PATH: '/usr/bin:/bin', HOME: staging, LANG: 'en_US.UTF-8', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1' }

  try {
    const generic = transport('generic', sources.generic ? await options.auth?.('generic') ?? null : null)
    const pypi = transport('pypi', sources.pypi ? await options.auth?.('pypi') ?? null : null)
    const plan = [
      { artifact: python, url: genericDownloadUrl(sources, python.url), via: generic },
      ...await Promise.all(wheels.map(async ({ name, artifact }) => ({
        artifact,
        url: await pypiArtifactUrl(sources, { name, filename: artifact.filename, url: artifact.url }, (page) => readComponentText(page, pypi)),
        via: pypi,
      }))),
    ]
    const files: string[] = []
    for (const { artifact, url, via } of plan) {
      if (signal?.aborted) throw new Error('aborted')
      const target = join(downloads, basename(artifact.filename))
      progress.phase('download', artifact.filename)
      await downloadVerified(
        { url, name: artifact.filename, digest: { algorithm: 'sha256', hex: artifact.sha256 }, size: artifact.size },
        target,
        { ...via, onBytes: (count) => progress.bytes(count, artifact.filename) },
      )
      files.push(target)
    }

    progress.phase('extract')
    const extract = pythonArchiveExtract(hostPlatform(), files[0] ?? '', staging)
    if (!extract) throw new ComponentError('install', 'Python runtime extract is not available on this system.')
    await runInstallTool(extract.command, extract.args, { env, ...(signal ? { signal } : {}) })
    const paths = runtimePaths(staging)
    if (!existsSync(paths.python)) throw new ComponentError('install', `The Python archive did not contain ${extract.python ?? macPythonBinary}.`)

    progress.phase('install')
    if (files.length > 1) {
      await runInstallTool(paths.python, [
        '-m', 'pip', 'install', '--isolated', '--no-index', '--no-deps', '--no-cache-dir',
        '--disable-pip-version-check', '--no-warn-script-location', '--only-binary', ':all:',
        ...files.slice(1),
      ], { cwd: staging, env, ...(signal ? { signal } : {}) })
    }
    await stripPackageManager(staging, paths.pythonDir)

    progress.phase('verify')
    const imports = (lock.verifyImports ?? []).filter((name) => /^[A-Za-z_][\w.]*$/u.test(name))
    await runInstallTool(paths.python, ['-c', ['import sys', ...imports.map((name) => `import ${name}`)].join('; ')], {
      cwd: staging, env: { ...env, MPLBACKEND: 'Agg', MPLCONFIGDIR: join(staging, 'mplconfig') }, ...(signal ? { signal } : {}),
    })

    await removeInsideRoot(staging, downloads)
    if (existsSync(join(staging, 'mplconfig'))) await removeInsideRoot(staging, join(staging, 'mplconfig'))
    const dir = await swapInComponent(root, componentId, lockId, staging, {
      arch,
      pythonVersion: lock.python.version,
      pythonRelease: lock.python.release,
      packages: lock.packages.map((pkg) => `${pkg.name}==${pkg.version}`),
    })
    return { lockId, dir, ...runtimePaths(dir), pythonVersion: lock.python.version }
  } catch (error) {
    if (existsSync(staging)) await removeInsideRoot(root, staging)
    if (error instanceof ComponentError && !signal?.aborted) throw error
    if (isAbortError(error, signal)) throw new ComponentError('cancelled', `Installing ${label} was cancelled.`)
    throw new ComponentError('install', `Installing ${label} failed: ${errorMessage(error)}`)
  }
}
