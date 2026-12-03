import { splitLines } from '../lib/splitLines.mjs'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runNode, socketSandbox } from './daemon-test-helpers.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { hostPlatform } from '../../electron/platform/host.ts'
import { pinnedNodePath, pinnedNodeVersion } from '../lib/nodePin.mjs'

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'tsrefs.mjs')
const repoModules = resolve(import.meta.dirname, '../../node_modules')
const root = temp.make('tsrefs-fixture-')
const { sockDir, stopDaemons } = socketSandbox('tsrefs-sock-')

const write = (rel, text) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text) }
const tsrefs = (...args) => runNode(script, args, root, { POUTINE_TSREFS_SOCK_DIR: sockDir })

beforeAll(() => {
  write('package.json', '{"name":"fixture","type":"module"}')
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(join(repoModules, 'ts-morph'), join(root, 'node_modules', 'ts-morph'))
  const compilerOptions = { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, noEmit: true }
  write('tsconfig.app.json', JSON.stringify({ compilerOptions, include: ['src'] }))
  write('tsconfig.node.json', JSON.stringify({ compilerOptions, include: ['electron'] }))
  write('src/greet.ts', 'export function greet(name: string) { return `hi ${name}` }\nexport const unused = 1\n')
  write('src/useGreet.ts', "import { greet } from './greet'\nexport const msg = greet('a')\n")
  write('src/lazy.ts', "export const load = () => import('./greet')\n")
  write('src/greet.test.ts', "import { greet } from './greet'\nexport const t = greet('test')\n")
  write('electron/main.ts', "import { greet } from '../src/greet'\nexport const m = greet('main')\n")
  write('src/GreetingCard.ts', 'export interface GreetingCard { text: string }\n')
  // 300 references to `big`, so its section overruns any fair share of the cap.
  write('src/big.ts', 'export const big = 1\n')
  write('src/useBig.ts', `import { big } from './big'\n${Array.from({ length: 300 }, (_, i) => `export const b${i} = big + ${i}`).join('\n')}\n`)
})

afterAll(() => {
  stopDaemons()
  rmSync(root, { recursive: true, force: true })
})

describe('tsrefs --no-daemon', () => {
  it('prints the definition and every reference with its line', () => {
    const r = tsrefs('greet', '--no-daemon')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('definition: src/greet.ts:1')
    expect(r.stdout).toContain('src/useGreet.ts')
    expect(r.stdout).toContain("2: export const msg = greet('a')")
    expect(r.stdout).toContain('electron/main.ts')
  })

  it('drops test files with --no-tests', () => {
    expect(tsrefs('greet', '--no-daemon').stdout).toContain('src/greet.test.ts')
    const r = tsrefs('greet', '--no-daemon', '--no-tests')
    expect(r.stdout).not.toContain('src/greet.test.ts')
    expect(r.stdout).toContain('(tests excluded)')
  })

  it('lists the importers of a file, including dynamic imports', () => {
    const r = tsrefs('--importers', 'src/greet.ts', '--no-daemon')
    expect(r.status).toBe(0)
    for (const f of ['src/useGreet.ts', 'src/lazy.ts', 'src/greet.test.ts', 'electron/main.ts']) expect(r.stdout).toContain(f)
  })

  it('exits 1 for a symbol that is not exported', () => {
    const r = tsrefs('doesNotExist', '--no-daemon')
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('no exported "doesNotExist"')
  })

  it('exits 64 with no symbol', () => {
    expect(tsrefs('--no-daemon').status).toBe(64)
  })

  it('prints one name exactly as before: no header, no section notes', () => {
    const r = tsrefs('greet', '--no-daemon')
    expect(r.stdout.trim()).toBe([
      'definition: src/greet.ts:1  FunctionDeclaration',
      '6 references in 3 files:',
      '  electron/main.ts', "    1: import { greet } from '../src/greet'", "    2: export const m = greet('main')",
      '  src/greet.test.ts', "    1: import { greet } from './greet'", "    2: export const t = greet('test')",
      '  src/useGreet.ts', "    1: import { greet } from './greet'", "    2: export const msg = greet('a')",
    ].join('\n'))
  })
})

describe('tsrefs --find', () => {
  it('lists the exported names matching the regex, case-insensitively, with kind and definition line, sorted', () => {
    const r = tsrefs('--find', '^GREET', '--no-daemon')
    expect(r.status).toBe(0)
    expect(splitLines(r.stdout.trim())).toEqual([
      '2 exported names match /^GREET/i:',
      '  greet  FunctionDeclaration  src/greet.ts:1',
      '  GreetingCard  InterfaceDeclaration  src/GreetingCard.ts:1',
    ])
  })

  it('exits 1 when no exported name matches', () => {
    const r = tsrefs('--find', 'zz+top', '--no-daemon')
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('no exported name matches /zz+top/i')
  })

  it('drops names defined in test files with --no-tests', () => {
    expect(tsrefs('--find', '^t$', '--no-daemon').stdout).toContain('src/greet.test.ts:2')
    expect(tsrefs('--find', '^t$', '--no-daemon', '--no-tests').status).toBe(1)
  })

  it('exits 64 for a regex that does not compile or a missing value', () => {
    expect(tsrefs('--find', '(', '--no-daemon').status).toBe(64)
    expect(tsrefs('--no-daemon', '--find').status).toBe(64)
  })
})

describe('tsrefs with several names', () => {
  it('answers each name under its own header, and a miss under its header with exit 1', () => {
    const r = tsrefs('greet', 'doesNotExist', 'msg', '--no-daemon')
    expect(r.status).toBe(1)
    const at = (h) => r.stdout.indexOf(`== ${h}\n`)
    expect(at('greet')).toBeGreaterThanOrEqual(0)
    expect(at('doesNotExist')).toBeGreaterThan(at('greet'))
    expect(at('msg')).toBeGreaterThan(at('doesNotExist'))
    expect(r.stdout).toContain('no exported "doesNotExist"')
    expect(r.stdout).toContain('definition: src/useGreet.ts:2')
  })

  it('combines --find with names', () => {
    const r = tsrefs('--find', 'card', 'greet', '--no-daemon')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('== --find card\n1 exported names match /card/i:')
    expect(r.stdout).toContain('== greet\ndefinition: src/greet.ts:1')
  })

  it('cuts only the name that overruns its share, and says so under its header', () => {
    const r = tsrefs('big', 'greet', '--no-daemon')
    expect(r.status).toBe(0)
    const [big, greet] = r.stdout.split('== greet\n')
    expect(big).toMatch(/… \(big: cut at its ~\d+-byte share of the ~6 KB cap/)
    expect(greet).toContain("export const msg = greet('a')")
    expect(greet).not.toContain('cut at its')
    expect(r.stdout.length).toBeLessThan(6300)
  })
})

describe('tsrefs daemon', () => {
  it('starts a daemon on a test socket dir, answers again from it, and stops by PID', () => {
    const first = tsrefs('greet', '--no-tests')
    expect(first.status).toBe(0)
    expect(first.stdout).toContain('tsrefs daemon')
    expect(tsrefs('--importers', 'src/greet.ts').stdout).toContain('re-read')
  })

  it('starts its daemon on the pinned node, and names the install command when that node is missing', () => {
    const home = temp.make('tsrefs-node-home-')
    const sandbox = socketSandbox('tsrefs-pin-sock-')
    const env = { POUTINE_TSREFS_SOCK_DIR: sandbox.sockDir, POUTINE_NODE_HOME: home }
    try {
      const missing = runNode(script, ['greet', '--no-tests'], root, env)
      expect([missing.status, missing.stdout]).toEqual([69, expect.stringContaining('install it with scripts/dev/node-pin.sh')])
      const bin = join(home, pinnedNodeVersion(), 'bin')
      const marker = join(home, 'daemon-argv.txt')
      mkdirSync(bin, { recursive: true })
      if (hostPlatform() === 'win32') {
        copyFileSync(process.execPath, pinnedNodePath(undefined, env))
      } else {
        writeFileSync(join(bin, 'node'), `#!/bin/sh\necho "$@" > '${marker}'\nexec '${process.execPath}' "$@"\n`)
        chmodSync(join(bin, 'node'), 0o755)
      }
      expect(runNode(script, ['greet', '--no-tests'], root, env).status).toBe(0)
      if (hostPlatform() !== 'win32') expect(readFileSync(join(home, 'daemon-argv.txt'), 'utf8')).toMatch(/tsrefs\S* --daemon \S*tsrefs-fixture-/)
    } finally {
      sandbox.stopDaemons()
    }
  })
})
