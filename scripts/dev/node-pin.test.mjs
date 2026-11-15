import { spawnSync } from 'node:child_process'
import { shasumBin, tarBin } from '../lib/systemBins.mjs'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { nodePinFix, nodePinProblems, pinnedNodePath, pinnedNodeVersion } from '../lib/nodePin.mjs'

const temp = useTempDirs('poutine-node-pin-')
const script = resolve(import.meta.dirname, 'node-pin.sh')
const version = '9.8.7'
const name = `node-v${version}-darwin-arm64`

/** A repo holding .node-version and a link to node-pin.sh (it reads the version beside itself), a node home and a dist dir. */
function setup({ sum } = {}) {
  const dir = temp.make('case-')
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, 'scripts/dev'), { recursive: true })
  writeFileSync(join(repo, '.node-version'), `${version}\n`)
  symlinkSync(script, join(repo, 'scripts/dev/node-pin.sh'))
  const stage = join(dir, 'stage', name, 'bin')
  mkdirSync(stage, { recursive: true })
  writeFileSync(join(stage, 'node'), `#!/bin/sh\n[ "$1" = -v ] && { echo v${version}; exit 0; }\necho "ran $* \${PATH%%:*}"\n`)
  chmodSync(join(stage, 'node'), 0o755)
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

describe('the pinned node', () => {
  it('is one exact version, in .node-version and in package.json engines.node', () => {
    const packageJson = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8'))
    expect(pinnedNodeVersion()).toMatch(/^\d+\.\d+\.\d+$/)
    expect(packageJson.engines.node).toBe(pinnedNodeVersion())
  })

  it('is the node the installed Electron bundles (process.versions.node under ELECTRON_RUN_AS_NODE)', () => {
    const electron = resolve(import.meta.dirname, '../../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
    expect(existsSync(electron), 'Electron is not installed; run npm ci').toBe(true)
    const run = spawnSync(electron, ['-p', 'process.versions.node'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000 })
    expect(run.stdout.trim()).toBe(pinnedNodeVersion())
  })

  it('installs the checked tarball once into <home>/<version> and prints the path nodePin.mjs resolves', () => {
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

  it('refuses a tarball whose sha256 is not the one SHASUMS256.txt lists, and unpacks nothing', () => {
    const { home, pin } = setup({ sum: 'f'.repeat(64) })
    const result = pin()
    expect(result.status).toBe(69)
    expect(result.stderr).toContain(`SHASUMS256.txt says ${'f'.repeat(64)}; nothing was unpacked`)
    expect(readdirSync(home)).toEqual([])
  })

  it('refuses a .node-version that is not one exact version', () => {
    const { repo, pin } = setup()
    writeFileSync(join(repo, '.node-version'), '24\n')
    expect(pin('--path').stderr).toContain('not an exact version')
  })

  it('accepts only the pinned node at the pinned path, and names the install and the PATH fix', () => {
    const { repo, env, pin } = setup()
    expect(nodePinProblems({ repo, env, execPath: '/opt/homebrew/bin/node', version: `v${version}` })).toEqual([`the pinned node ${version} is not installed at ${pinnedNodePath(repo, env)}`])
    pin()
    const pinned = pinnedNodePath(repo, env)
    expect(nodePinProblems({ repo, env, execPath: pinned, version: `v${version}` })).toEqual([])
    expect(nodePinProblems({ repo, env, execPath: '/opt/homebrew/bin/node', version: `v${version}` })[0]).toContain(`the gate runs only on the pinned node ${version} at ${pinned}`)
    expect(nodePinProblems({ repo, env, execPath: pinned, version: 'v26.13.0' })[0]).toContain('this is node v26.13.0')
    expect(nodePinFix('npm run gate')).toBe('run `scripts/dev/node-pin.sh` (it installs the pinned node when it is missing), then `npm run gate`: package.json runs the gate on the pinned node (`scripts/dev/node-pin.sh --run`)')
  })
})
