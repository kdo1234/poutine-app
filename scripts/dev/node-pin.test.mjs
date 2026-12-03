import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { shasumBin, tarBin } from '../lib/systemBins.mjs'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hostPlatform } from '../../electron/platform/host.ts'
import { itOnOs } from '../../src/test/skipPolicy.ts'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { nodePinFix, nodePinProblems, pinnedNodePath, pinnedNodeVersion } from '../lib/nodePin.mjs'

const windows = hostPlatform() === 'win32'
// node-pin.sh resolves and runs the pinned node on macOS and Linux; it downloads only the darwin-arm64 tarball.
const onPosix = (title, fn) => itOnOs(['darwin', 'linux'], 'node-pin.sh (Windows uses node_pin.py)')(title, fn)
const onMacInstall = (title, fn) => itOnOs(['darwin'], 'the node-pin.sh download, which takes only the darwin-arm64 tarball')(title, fn)
const onWindows = (title, fn) => itOnOs(['win32'], 'the Windows node pin')(title, fn)
// Linux and macOS name the program python3; Windows names it python.
const python = spawnSync(windows ? 'python' : 'python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim()

const temp = useTempDirs('poutine-node-pin-')
const script = resolve(import.meta.dirname, 'node-pin.sh')
const version = '9.8.7'
const name = `node-v${version}-darwin-arm64`

/** A stand-in node: answers `-v` with the fixture version, otherwise prints its arguments and the first PATH entry. */
function writeStandInNode(path) {
  writeFileSync(path, `#!/bin/sh\n[ "$1" = -v ] && { echo v${version}; exit 0; }\necho "ran $* \${PATH%%:*}"\n`)
  chmodSync(path, 0o755)
}

/** Put the stand-in at the pinned path, as an install would leave it. */
function placePinnedNode(repo, env) {
  const pinned = pinnedNodePath(repo, env)
  mkdirSync(join(pinned, '..'), { recursive: true })
  writeStandInNode(pinned)
  return pinned
}

/** A repo holding .node-version and a link to node-pin.sh (it reads the version beside itself), a node home and a dist dir. */
function setup({ sum } = {}) {
  const dir = temp.make('case-')
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, 'scripts/dev'), { recursive: true })
  writeFileSync(join(repo, '.node-version'), `${version}\n`)
  symlinkSync(script, join(repo, 'scripts/dev/node-pin.sh'))
  const stage = join(dir, 'stage', name, 'bin')
  mkdirSync(stage, { recursive: true })
  writeStandInNode(join(stage, 'node'))
  const dist = join(dir, 'dist', `v${version}`)
  mkdirSync(dist, { recursive: true })
  const tarball = join(dist, `${name}.tar.gz`)
  spawnSync(tarBin, ['-czf', tarball, '-C', join(dir, 'stage'), name])
  const real = spawnSync(shasumBin, ['-a', '256', tarball], { encoding: 'utf8' }).stdout.split(' ')[0]
  writeFileSync(join(dist, 'SHASUMS256.txt'), `${'0'.repeat(64)}  ${name}.tar.xz\n${sum ?? real}  ${name}.tar.gz\n`)
  const env = { ...process.env, POUTINE_NODE_HOME: join(dir, 'home'), POUTINE_NODE_DIST: `file://${join(dir, 'dist')}` }
  const pin = (...args) => spawnSync('/bin/sh', [join(repo, 'scripts/dev/node-pin.sh'), ...args], { encoding: 'utf8', env })
  return { repo, env, home: join(dir, 'home'), pin }
}

/** The Windows installer, fed a zip whose node.exe is a Python stand-in. The script is linked into the fixture so it reads that fixture's .node-version. */
function windowsSetup({ sum } = {}) {
  const dir = temp.make('case-')
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, 'scripts/dev'), { recursive: true })
  writeFileSync(join(repo, '.node-version'), `${version}\n`)
  symlinkSync(resolve(import.meta.dirname, 'node_pin.py'), join(repo, 'scripts/dev/node_pin.py'))
  const folder = `node-v${version}-win-x64`
  const standIn = join(dir, 'node.exe')
  writeFileSync(standIn, `import os, sys\nif len(sys.argv) > 1 and sys.argv[1] == '-v':\n    print('v${version}')\n    raise SystemExit(0)\nprint('ran ' + ' '.join(sys.argv[1:]) + ' ' + os.environ.get('PATH', '').split(os.pathsep)[0])\n`)
  const dist = join(dir, 'dist', `v${version}`)
  mkdirSync(dist, { recursive: true })
  const zip = join(dist, `${folder}.zip`)
  const packed = spawnSync(python, ['-c', 'import sys, zipfile\nfolder, src, dest = sys.argv[1:]\nwith zipfile.ZipFile(dest, "w") as archive:\n    archive.write(src, folder + "/node.exe")\n', folder, standIn, zip], { encoding: 'utf8' })
  if (packed.status !== 0) throw new Error(packed.stderr || 'could not write the node zip')
  const real = createHash('sha256').update(readFileSync(join(dist, `${folder}.zip`))).digest('hex')
  writeFileSync(join(dist, 'SHASUMS256.txt'), `${'0'.repeat(64)}  ${folder}.tar.gz\n${sum ?? real}  ${folder}.zip\n`)
  const env = { ...process.env, POUTINE_NODE_HOME: join(dir, 'home'), POUTINE_NODE_DIST: pathToFileURL(join(dir, 'dist')).href, POUTINE_NODE_MACHINE: 'AMD64' }
  const pin = (...args) => spawnSync(python, [join(repo, 'scripts/dev/node_pin.py'), ...args], { encoding: 'utf8', env })
  return { repo, env, home: join(dir, 'home'), pin }
}

describe('the pinned node', () => {
  it('is one exact version, in .node-version and in package.json engines.node', () => {
    const packageJson = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8'))
    expect(pinnedNodeVersion()).toMatch(/^\d+\.\d+\.\d+$/)
    expect(packageJson.engines.node).toBe(pinnedNodeVersion())
  })

  it('is the node the installed Electron bundles (process.versions.node under ELECTRON_RUN_AS_NODE)', () => {
    const binary = { win32: 'electron.exe', darwin: 'Electron.app/Contents/MacOS/Electron' }[hostPlatform()] ?? 'electron'
    const electron = resolve(import.meta.dirname, '../../node_modules/electron/dist', binary)
    expect(existsSync(electron), 'Electron is not installed; run npm ci').toBe(true)
    const run = spawnSync(electron, ['-p', 'process.versions.node'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000 })
    expect(run.stdout.trim()).toBe(pinnedNodeVersion())
  })

  onMacInstall('installs the checked tarball once into <home>/<version> and prints the path nodePin.mjs resolves', () => {
    const { repo, env, home, pin } = setup()
    expect(pinnedNodeVersion(repo)).toBe(version)
    const missing = pin('--path')
    expect(missing.status).toBe(69)
    expect(missing.stderr).toContain('install it with scripts/dev/node-pin.sh')
    expect(existsSync(home)).toBe(false)
    const first = pin()
    expect(first.status, first.stderr).toBe(0)
    expect(first.stdout.trim()).toBe(pinnedNodePath(repo, env))
    expect(first.stdout.trim()).toBe(join(home, version, 'bin/node'))
    expect(first.stderr).toContain('matches SHASUMS256.txt')
    expect(readdirSync(home)).toEqual([version])
    expect(pin('--path').stdout.trim()).toBe(pinnedNodePath(repo, env))
    const again = pin()
    expect(again.stderr).toBe('')
    expect(again.stdout.trim()).toBe(pinnedNodePath(repo, env))
    expect(pin('--run', 'scripts/gate.mjs', '--quick').stdout.trim()).toBe(`ran scripts/gate.mjs --quick ${join(home, version, 'bin')}`)
  })

  onMacInstall('refuses a tarball whose sha256 is not the one SHASUMS256.txt lists, and unpacks nothing', () => {
    const { home, pin } = setup({ sum: 'f'.repeat(64) })
    const result = pin()
    expect(result.status).toBe(69)
    expect(result.stderr).toContain(`SHASUMS256.txt says ${'f'.repeat(64)}; nothing was unpacked`)
    expect(readdirSync(home)).toEqual([])
  })

  onPosix('refuses a .node-version that is not one exact version', () => {
    const { repo, pin } = setup()
    writeFileSync(join(repo, '.node-version'), '24\n')
    expect(pin('--path').stderr).toContain('not an exact version')
  })

  onPosix('resolves and runs an installed pinned node with --path and --run, and downloads nothing', () => {
    const { repo, env, home, pin } = setup()
    const pinned = placePinnedNode(repo, env)
    expect(pinned).toBe(join(home, version, 'bin/node'))
    expect(pin('--path').stdout.trim()).toBe(pinned)
    const run = pin('--run', 'scripts/gate.mjs', '--quick')
    expect(run.stdout.trim()).toBe(`ran scripts/gate.mjs --quick ${join(home, version, 'bin')}`)
    expect(run.stderr).toBe('')
    expect(readdirSync(home)).toEqual([version])
  })

  onPosix('accepts only the pinned node at the pinned path, and names the install and the PATH fix', () => {
    const { repo, env } = setup()
    expect(nodePinProblems({ repo, env, execPath: '/opt/homebrew/bin/node', version: `v${version}` })).toEqual([`the pinned node ${version} is not installed at ${pinnedNodePath(repo, env)}`])
    const pinned = placePinnedNode(repo, env)
    expect(nodePinProblems({ repo, env, execPath: pinned, version: `v${version}` })).toEqual([])
    expect(nodePinProblems({ repo, env, execPath: '/opt/homebrew/bin/node', version: `v${version}` })[0]).toContain(`the gate runs only on the pinned node ${version} at ${pinned}`)
    expect(nodePinProblems({ repo, env, execPath: pinned, version: 'v26.13.0' })[0]).toContain('this is node v26.13.0')
    expect(nodePinFix('npm run gate')).toBe('run `scripts/dev/node-pin.sh` (it installs the pinned node when it is missing), then `npm run gate`: package.json runs the gate on the pinned node (`scripts/dev/node-pin.sh --run`)')
  })

  onWindows('installs the checked zip once into <home>/<version>/node.exe and prints the path nodePin.mjs resolves', () => {
    const { repo, env, home, pin } = windowsSetup()
    expect(pinnedNodeVersion(repo)).toBe(version)
    const missing = pin('--path')
    expect(missing.status).toBe(69)
    expect(missing.stderr).toContain('install it with scripts/dev/node_pin.py')
    expect(existsSync(home)).toBe(false)
    const first = pin()
    expect(first.status, first.stderr).toBe(0)
    expect(first.stdout.trim()).toBe(pinnedNodePath(repo, env))
    expect(first.stdout.trim()).toBe(join(home, version, 'node.exe'))
    expect(first.stderr).toContain('matches SHASUMS256.txt')
    expect(readdirSync(home)).toEqual([version])
    expect(pin('--path').stdout.trim()).toBe(pinnedNodePath(repo, env))
    const again = pin()
    expect(again.stderr).toBe('')
    expect(again.stdout.trim()).toBe(pinnedNodePath(repo, env))
    expect(pin('--run', 'scripts/gate.mjs', '--quick').stdout.trim()).toBe(`ran scripts/gate.mjs --quick ${join(home, version)}`)
  })

  onWindows('refuses a zip whose sha256 is not the one SHASUMS256.txt lists, and unpacks nothing', () => {
    const { home, pin } = windowsSetup({ sum: 'f'.repeat(64) })
    const result = pin()
    expect(result.status).toBe(69)
    expect(result.stderr).toContain(`SHASUMS256.txt says ${'f'.repeat(64)}; nothing was unpacked`)
    expect(readdirSync(home)).toEqual([])
  })

  onWindows('refuses a .node-version that is not one exact version', () => {
    const { repo, pin } = windowsSetup()
    writeFileSync(join(repo, '.node-version'), '24\n')
    expect(pin('--path').stderr).toContain('not an exact version')
  })

  onWindows('accepts only the pinned node at the pinned path, and names the install and the PATH fix', () => {
    const { repo, env, pin } = windowsSetup()
    expect(nodePinProblems({ repo, env, execPath: 'C:\\node\\node.exe', version: `v${version}` })).toEqual([`the pinned node ${version} is not installed at ${pinnedNodePath(repo, env)}`])
    pin()
    const pinned = pinnedNodePath(repo, env)
    expect(nodePinProblems({ repo, env, execPath: pinned, version: `v${version}` })).toEqual([])
    expect(nodePinProblems({ repo, env, execPath: 'C:\\node\\node.exe', version: `v${version}` })[0]).toContain(`the gate runs only on the pinned node ${version} at ${pinned}`)
    expect(nodePinFix('npm run gate')).toContain('`scripts/dev/node-pin.sh`')
  })
})
