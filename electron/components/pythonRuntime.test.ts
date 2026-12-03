import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ComponentInstallProgress } from '../../src/domain/componentInstallState'
import runtimeLock from '../../sandbox/runtime-lock.json' with { type: 'json' }
import { guardedFetch, startComponentFixtureServer } from '../testFixtures/componentFixtures'
import { readInstalledComponents, verifyInstalledComponent } from './componentInstaller'
import { pythonRuntimeRequirement, requirementInstallState } from './componentFeatures'
import {
  installedPythonRuntime,
  installPythonRuntime,
  pythonRuntimeComponentId,
  pythonRuntimeLockId,
  type PythonRuntimeArtifact,
  type PythonRuntimeLock,
} from './pythonRuntime'
import { at } from '../../src/test/at';

const windows = process.platform === 'win32'

// A fake "standalone CPython" tarball. On Darwin, bin/python3 is a shell script.
// On Windows the archive is the layout the installer runs: python\python.exe, built
// with the same tar.exe the Windows extract owner uses, plus a win_amd64 wheel name.
function buildFakePythonTarball(workDir: string): Buffer {
  const root = join(workDir, 'tar-src')
  const python = join(root, 'python')
  mkdirSync(join(python, 'bin'), { recursive: true })
  mkdirSync(join(python, 'lib', 'python3.13', 'site-packages', 'pip'), { recursive: true })
  writeFileSync(join(python, 'bin', 'pip3'), '#!/bin/sh\n')
  if (windows) {
    const source = join(workDir, 'fake-python.cs')
    writeFileSync(source, [
      'using System;',
      'using System.IO;',
      'class FakePython {',
      '  static int Main(string[] args) {',
      '    string here = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);',
      '    string installed = Path.Combine(here, "installed.txt");',
      '    if (args.Length >= 2 && args[0] == "-m" && args[1] == "pip") {',
      '      for (int i = 2; i < args.Length; i++) {',
      '        if (args[i].EndsWith(".whl", StringComparison.OrdinalIgnoreCase))',
      '          File.AppendAllText(installed, Path.GetFileName(args[i]) + "\\n");',
      '      }',
      '      return 0;',
      '    }',
      '    if (args.Length >= 1 && args[0] == "-c") {',
      '      if (File.Exists(installed)) return 0;',
      '      Console.Error.WriteLine("packages missing");',
      '      return 3;',
      '    }',
      '    return 9;',
      '  }',
      '}',
      '',
    ].join('\n'))
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    execFileSync(join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/target:exe', `/out:${join(python, 'python.exe')}`, source])
  } else {
    writeFileSync(join(python, 'bin', 'python3'), [
      '#!/bin/sh',
      'here="$(cd "$(dirname "$0")/.." && pwd)"',
      'if [ "$1" = "-m" ] && [ "$2" = "pip" ]; then',
      '  shift 2; for arg in "$@"; do case "$arg" in *.whl) basename "$arg" >> "$here/installed.txt";; esac; done',
      '  exit 0',
      'fi',
      'if [ "$1" = "-c" ]; then [ -f "$here/installed.txt" ] && exit 0; echo "packages missing" >&2; exit 3; fi',
      'exit 9',
      '',
    ].join('\n'))
    chmodSync(join(python, 'bin', 'python3'), 0o755)
  }
  const tarball = join(workDir, 'python.tar.gz')
  const tar = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
  execFileSync(tar, ['-czf', tarball, '-C', root, 'python'])
  return readFileSync(tarball)
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const numpyWheel = windows ? 'numpy-2.0-cp313-cp313-win_amd64.whl' : 'numpy-2.0-cp313-cp313-macosx_11_0_arm64.whl'
const sixWheel = 'six-1.0-py3-none-any.whl'
const githubPython = 'https://github.com/astral-sh/python-build-standalone/releases/download/20260924/python.tar.gz'
const pythonHosted = 'https://files.pythonhosted.org/packages/ab/cd'

describe('installPythonRuntime (the first managed component)', () => {
  let server: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let workDir = ''
  let files: Record<string, Buffer> = {}

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'poutine-runtime-test-'))
    files = {
      '/python.tar.gz': buildFakePythonTarball(workDir),
      [`/${numpyWheel}`]: Buffer.alloc(300_000, 7),
      [`/${sixWheel}`]: Buffer.from('six wheel'),
    }
    server = await startComponentFixtureServer(Object.fromEntries(Object.entries(files).map(([path, body]) => [path, { body }])))
  })

  afterAll(async () => {
    await server.close()
    rmSync(workDir, { recursive: true, force: true })
  })

  function artifact(path: string, overrides: Partial<PythonRuntimeArtifact> = {}): PythonRuntimeArtifact {
    const body = at(files, path)
    return { filename: path.slice(1), url: `${server.origin}${path}`, sha256: sha256(body), size: body.length, ...overrides }
  }

  function lock(overrides: { numpy?: Partial<PythonRuntimeArtifact>; missingWheel?: boolean; verifyImports?: string[]; canonical?: boolean } = {}): PythonRuntimeLock {
    const canonical = (url: string) => (overrides.canonical ? { url } : {})
    return {
      python: { version: '3.13.15', release: '20260924', artifacts: { arm64: artifact('/python.tar.gz', canonical(githubPython)) } },
      packages: [
        {
          name: 'numpy',
          version: '2.0',
          artifacts: {
            arm64: overrides.missingWheel
              ? { filename: 'gone.whl', url: `${server.origin}/gone.whl`, sha256: '0'.repeat(64), size: 10 }
              : artifact(`/${numpyWheel}`, { ...canonical(`${pythonHosted}/${numpyWheel}`), ...overrides.numpy }),
          },
        },
        { name: 'six', version: '1.0', artifacts: { arm64: artifact(`/${sixWheel}`, canonical(`${pythonHosted}/${sixWheel}`)) } },
      ],
      ...(overrides.verifyImports ? { verifyImports: overrides.verifyImports } : {}),
    }
  }

  const freshRoot = () => join(mkdtempSync(join(workDir, 'profile-')), 'components')
  const staging = (root: string) => (existsSync(root) ? readdirSync(root).filter((entry) => entry.startsWith('.staging-')) : [])
  const versions = (root: string) => readdirSync(join(root, pythonRuntimeComponentId))

  it('downloads, verifies, installs the locked wheels offline, strips pip, and records the install', async () => {
    const root = freshRoot()
    const progress: ComponentInstallProgress[] = []
    const installed = await installPythonRuntime({ root, lock: lock(), arch: 'arm64', onProgress: (event) => progress.push(event), allowHttpLoopback: true, fetchImpl: guardedFetch })
    const lockId = pythonRuntimeLockId(lock(), 'arm64')
    expect(installed.dir).toBe(join(root, pythonRuntimeComponentId, lockId))
    expect(installed.python).toBe(windows ? join(installed.dir, 'python', 'python.exe') : join(installed.dir, 'python', 'bin', 'python3'))
    expect(readFileSync(join(installed.dir, 'python', 'installed.txt'), 'utf8').trim().split('\n').sort()).toEqual([numpyWheel, sixWheel])
    // No package manager is left in the runtime: the package set is fixed.
    expect(existsSync(join(installed.dir, 'python', 'lib', 'python3.13', 'site-packages', 'pip'))).toBe(false)
    expect(existsSync(join(installed.dir, 'python', 'bin', 'pip3'))).toBe(false)
    // Downloads and staging are gone; installed.json records the version.
    expect(readdirSync(root).sort()).toEqual(['installed.json', pythonRuntimeComponentId])
    expect(versions(root)).toEqual([lockId])
    expect(existsSync(join(installed.dir, 'downloads'))).toBe(false)
    expect(readInstalledComponents(root)[pythonRuntimeComponentId]).toMatchObject({ version: lockId, arch: 'arm64', packages: ['numpy==2.0', 'six==1.0'] })
    expect(installedPythonRuntime(root, lock(), 'arm64')?.python).toBe(installed.python)
    expect(requirementInstallState(root, pythonRuntimeRequirement('arm64', lock()))).toEqual({ state: 'installed', version: lockId })
    // Verify re-hashes the unpacked runtime against the manifest the swap wrote.
    await expect(verifyInstalledComponent(root, pythonRuntimeComponentId)).resolves.toMatchObject({ ok: true, changed: [], missing: [] })

    const total = Object.values(files).reduce((sum, body) => sum + body.length, 0)
    const downloads = progress.filter((event) => event.phase === 'download')
    expect(downloads.at(-1)).toMatchObject({ receivedBytes: total, totalBytes: total })
    expect(downloads.every((event, index) => index === 0 || event.receivedBytes >= at(downloads, index - 1).receivedBytes)).toBe(true)
    expect(progress.map((event) => event.phase)).toEqual(expect.arrayContaining(['download', 'extract', 'install', 'verify']))
  })

  it('refuses an artifact whose checksum does not match the lock and leaves nothing behind', async () => {
    const root = freshRoot()
    const promise = installPythonRuntime({ root, lock: lock({ numpy: { sha256: 'f'.repeat(64) } }), arch: 'arm64', allowHttpLoopback: true, fetchImpl: guardedFetch })
    await expect(promise).rejects.toMatchObject({ code: 'checksum' })
    await expect(promise).rejects.toThrow(/The file from 127\.0\.0\.1:\d+ doesn't match the pinned checksum \(numpy-2\.0-cp313/)
    expect(staging(root)).toEqual([])
    expect(installedPythonRuntime(root, lock(), 'arm64')).toBeNull()
  })

  it('reports a clear download error for a missing artifact', async () => {
    const root = freshRoot()
    await expect(installPythonRuntime({ root, lock: lock({ missingWheel: true }), arch: 'arm64', allowHttpLoopback: true, fetchImpl: guardedFetch }))
      .rejects.toMatchObject({ code: 'download', message: expect.stringMatching(/gone\.whl.*404/) })
    expect(staging(root)).toEqual([])
  })

  it('cancels mid-download: the staging folder goes and the installed version stays', async () => {
    const root = freshRoot()
    const first = await installPythonRuntime({ root, lock: lock(), arch: 'arm64', allowHttpLoopback: true, fetchImpl: guardedFetch })
    server.routes[`/${numpyWheel}`] = { body: at(files, `/${numpyWheel}`), trickleMs: 5 }
    try {
      const controller = new AbortController()
      const next = lock({ verifyImports: ['six'] })
      const promise = installPythonRuntime({
        root,
        lock: next,
        arch: 'arm64',
        signal: controller.signal,
        allowHttpLoopback: true,
        fetchImpl: guardedFetch,
        onProgress: (event) => {
          if (event.phase === 'download' && event.artifact === numpyWheel && event.receivedBytes > at(files, '/python.tar.gz').length) controller.abort()
        },
      })
      await expect(promise).rejects.toMatchObject({ code: 'cancelled' })
      expect(staging(root)).toEqual([])
      expect(versions(root)).toEqual([first.lockId])
      expect(installedPythonRuntime(root, lock(), 'arm64')?.dir).toBe(first.dir)
      expect(requirementInstallState(root, pythonRuntimeRequirement('arm64', next))).toEqual({ state: 'update-available', installedVersion: first.lockId, pinnedVersion: pythonRuntimeLockId(next, 'arm64') })
    } finally {
      server.routes[`/${numpyWheel}`] = { body: at(files, `/${numpyWheel}`) }
    }
  })

  it('only downloads over https (plain http only to loopback when explicitly allowed)', async () => {
    await expect(installPythonRuntime({ root: freshRoot(), lock: lock(), arch: 'arm64', fetchImpl: guardedFetch }))
      .rejects.toMatchObject({ code: 'download', message: expect.stringMatching(/https/) })
  })

  it('reports an unsupported architecture instead of guessing', async () => {
    await expect(installPythonRuntime({ root: freshRoot(), lock: lock(), arch: 'x64', allowHttpLoopback: true, fetchImpl: guardedFetch }))
      .rejects.toMatchObject({ code: 'unsupported' })
    expect(requirementInstallState(freshRoot(), pythonRuntimeRequirement('x64', lock()))).toMatchObject({ state: 'unavailable-on-this-mac' })
  })

  it('updates by staging the new lock, swapping it in, then removing the old version', async () => {
    const root = freshRoot()
    const old = await installPythonRuntime({ root, lock: lock(), arch: 'arm64', allowHttpLoopback: true, fetchImpl: guardedFetch })
    const next = lock({ verifyImports: ['six'] })
    const installed = await installPythonRuntime({ root, lock: next, arch: 'arm64', allowHttpLoopback: true, fetchImpl: guardedFetch })
    expect(installed.lockId).not.toBe(old.lockId)
    expect(versions(root)).toEqual([installed.lockId])
    expect(at(readInstalledComponents(root), pythonRuntimeComponentId).version).toBe(installed.lockId)
    expect(installedPythonRuntime(root, lock(), 'arm64')).toBeNull()
  })

  describe('from custom sources (Artifactory remotes of GitHub releases and a PyPI simple index, under their path prefixes)', () => {
    const token = { authorization: 'Bearer mirror-token' }

    function mirrorRoutes(options: { tarball?: Buffer } = {}) {
      server.routes['/artifactory/github-remote/astral-sh/python-build-standalone/releases/download/20260924/python.tar.gz'] = { body: options.tarball ?? at(files, '/python.tar.gz') }
      server.routes['/artifactory/api/pypi/pypi-remote/simple/numpy/'] = { body: `<html><body><a href="../../packages/${numpyWheel}#sha256=${sha256(at(files, `/${numpyWheel}`))}">${numpyWheel}</a></body></html>` }
      server.routes['/artifactory/api/pypi/pypi-remote/simple/six/'] = { body: `<a href="${server.origin}/files/${sixWheel}">${sixWheel}</a>` }
      // The mirror hands the numpy wheel off to another host (a signed storage URL).
      server.routes[`/artifactory/api/pypi/pypi-remote/packages/${numpyWheel}`] = { redirect: `${server.otherOrigin}/storage/${numpyWheel}` }
      server.routes[`/storage/${numpyWheel}`] = { body: at(files, `/${numpyWheel}`) }
      server.routes[`/files/${sixWheel}`] = { body: at(files, `/${sixWheel}`) }
    }

    it('fetches every artifact from the mirror, sends the token only to its origin, and installs the same pinned bytes', async () => {
      mirrorRoutes()
      server.requests.length = 0
      const root = freshRoot()
      const sources = { generic: `${server.origin}/artifactory/github-remote`, pypi: `${server.origin}/artifactory/api/pypi/pypi-remote/simple` }
      const installed = await installPythonRuntime({
        root,
        lock: lock({ canonical: true }),
        arch: 'arm64',
        sources,
        auth: async () => ({ origin: server.origin, ...token }),
        fetchImpl: guardedFetch,
      })
      expect(installedPythonRuntime(root, lock({ canonical: true }), 'arm64')?.dir).toBe(installed.dir)
      const toMirror = server.requests.filter((request) => request.headers.host === new URL(server.origin).host)
      const toStorage = server.requests.filter((request) => request.headers.host === new URL(server.otherOrigin).host)
      expect(toMirror.map((request) => request.url)).toEqual(expect.arrayContaining([
        '/artifactory/github-remote/astral-sh/python-build-standalone/releases/download/20260924/python.tar.gz', '/artifactory/api/pypi/pypi-remote/simple/numpy/', `/artifactory/api/pypi/pypi-remote/packages/${numpyWheel}`,
      ]))
      expect(toMirror.every((request) => request.headers.authorization === token.authorization)).toBe(true)
      expect(toStorage.map((request) => request.url)).toEqual([`/storage/${numpyWheel}`])
      expect(at(toStorage, 0).headers.authorization).toBeUndefined()
    })

    it('fails closed on a mirror file that does not match the pin, with no fallback to the public source', async () => {
      mirrorRoutes({ tarball: Buffer.from('not the pinned python') })
      server.requests.length = 0
      const root = freshRoot()
      const promise = installPythonRuntime({ root, lock: lock({ canonical: true }), arch: 'arm64', sources: { generic: `${server.origin}/artifactory/github-remote`, pypi: `${server.origin}/artifactory/api/pypi/pypi-remote/simple` }, fetchImpl: guardedFetch })
      await expect(promise).rejects.toMatchObject({ code: 'checksum', message: expect.stringMatching(/^The file from 127\.0\.0\.1:\d+ doesn't match the pinned checksum/) })
      expect(server.requests.filter((request) => request.url.endsWith('python.tar.gz'))).toHaveLength(1)
      expect(staging(root)).toEqual([])
    })
  })
})

describe('the committed runtime lock', () => {
  it('pins CPython and every package for both Mac architectures with sha256 checksums', () => {
    const lockFile = runtimeLock as PythonRuntimeLock
    for (const arch of ['arm64', 'x64'] as const) {
      const python = lockFile.python.artifacts[arch]
      expect(python?.url).toMatch(/^https:\/\/github\.com\/astral-sh\/python-build-standalone\/releases\/download\//)
      expect(python?.sha256).toMatch(/^[0-9a-f]{64}$/)
      for (const pkg of lockFile.packages) {
        const wheel = pkg.artifacts[arch]
        expect(wheel?.url, `${pkg.name} ${arch}`).toMatch(/^https:\/\/files\.pythonhosted\.org\/.+\.whl$/)
        expect(wheel?.sha256, `${pkg.name} ${arch}`).toMatch(/^[0-9a-f]{64}$/)
      }
    }
    const names = lockFile.packages.map((pkg) => pkg.name)
    expect(names).toEqual(expect.arrayContaining(['pydantic-ai-slim', 'numpy', 'pandas', 'matplotlib', 'python-dateutil']))
    expect(names).not.toContain('pip')
  })

  it('derives a stable install id that changes when the lock changes', () => {
    const lockFile = runtimeLock as PythonRuntimeLock
    const id = pythonRuntimeLockId(lockFile, 'arm64')
    expect(id).toMatch(/^[0-9a-f]{16}$/)
    expect(pythonRuntimeLockId(lockFile, 'arm64')).toBe(id)
    const edited = { ...lockFile, packages: lockFile.packages.slice(1) }
    expect(pythonRuntimeLockId(edited, 'arm64')).not.toBe(id)
  })
})
