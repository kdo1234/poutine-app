import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import { hostPlatform } from '../electron/platform/host'
import { electronBuildLockCommand, electronBundleStale, electronViteBuildCommand, shouldRebuildElectronBundle } from './electron-launch.mjs'
import { splitLines } from './lib/splitLines.mjs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const tempDirs = useTempDirs('poutine-')

function touch(path: string, mtimeMs: number) {
  const when = new Date(mtimeMs)
  utimesSync(path, when, when)
}

/** Writes bundle outputs newer than every source path. */
function writeCurrentBundle(root: string, sources: string[]) {
  writeFileSync(join(root, 'out', 'main', 'main.js'), 'export {}\n')
  writeFileSync(join(root, 'dist', 'index.html'), '<html></html>\n')
  const built = Date.now() + 60_000
  touch(join(root, 'out', 'main', 'main.js'), built)
  touch(join(root, 'dist', 'index.html'), built)
  for (const path of sources) touch(path, built - 10_000)
  return built
}

describe('electron . launches a current bundle', () => {
  it('points package.json main at the launcher and packs that file', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { main: string; build: { files: string[] } }
    expect(pkg.main).toBe('scripts/electron-launch.mjs')
    expect(pkg.build.files).toContain('scripts/electron-launch.mjs')
    expect(shouldRebuildElectronBundle(true)).toBe(true)
    expect(shouldRebuildElectronBundle(undefined)).toBe(false)
  })

  it('treats a missing or older bundle as stale and a newer bundle as fresh', () => {
    const root = tempDirs.make('poutine-bundle-')
    mkdirSync(join(root, 'electron'), { recursive: true })
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(join(root, 'out', 'main'), { recursive: true })
    mkdirSync(join(root, 'dist'), { recursive: true })
    writeFileSync(join(root, 'electron', 'main.ts'), 'export {}\n')
    writeFileSync(join(root, 'src', 'main.tsx'), 'export {}\n')
    writeFileSync(join(root, 'package.json'), '{}\n')
    writeFileSync(join(root, 'index.html'), '<html></html>\n')
    writeFileSync(join(root, 'electron.vite.config.ts'), 'export {}\n')
    expect(electronBundleStale(root)).toBe(true)

    const built = writeCurrentBundle(root, [
      join(root, 'electron', 'main.ts'),
      join(root, 'src', 'main.tsx'),
      join(root, 'package.json'),
      join(root, 'index.html'),
      join(root, 'electron.vite.config.ts'),
    ])
    expect(electronBundleStale(root)).toBe(false)
    expect(statSync(join(root, 'out', 'main', 'main.js')).mtimeMs).toBeGreaterThan(statSync(join(root, 'electron', 'main.ts')).mtimeMs)

    touch(join(root, 'src', 'main.tsx'), built + 10_000)
    expect(electronBundleStale(root)).toBe(true)
  })

  it('treats a newer shared contract or sandbox runtime lock as stale', () => {
    const root = tempDirs.make('poutine-bundle-')
    mkdirSync(join(root, 'electron'), { recursive: true })
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(join(root, 'shared', 'contracts'), { recursive: true })
    mkdirSync(join(root, 'sandbox'), { recursive: true })
    mkdirSync(join(root, 'out', 'main'), { recursive: true })
    mkdirSync(join(root, 'dist'), { recursive: true })
    writeFileSync(join(root, 'electron', 'main.ts'), 'export {}\n')
    writeFileSync(join(root, 'src', 'main.tsx'), 'export {}\n')
    writeFileSync(join(root, 'shared', 'contracts', 'protocol.json'), '{}\n')
    writeFileSync(join(root, 'sandbox', 'runtime-lock.json'), '{}\n')
    writeFileSync(join(root, 'package.json'), '{}\n')
    writeFileSync(join(root, 'index.html'), '<html></html>\n')
    writeFileSync(join(root, 'electron.vite.config.ts'), 'export {}\n')
    const built = writeCurrentBundle(root, [
      join(root, 'electron', 'main.ts'),
      join(root, 'src', 'main.tsx'),
      join(root, 'shared', 'contracts', 'protocol.json'),
      join(root, 'sandbox', 'runtime-lock.json'),
      join(root, 'package.json'),
      join(root, 'index.html'),
      join(root, 'electron.vite.config.ts'),
    ])
    expect(electronBundleStale(root)).toBe(false)

    touch(join(root, 'shared', 'contracts', 'protocol.json'), built + 10_000)
    expect(electronBundleStale(root)).toBe(true)

    touch(join(root, 'shared', 'contracts', 'protocol.json'), built - 10_000)
    touch(join(root, 'sandbox', 'runtime-lock.json'), built + 10_000)
    expect(electronBundleStale(root)).toBe(true)
  })
})

describe('electron-vite rebuild command', () => {
  it('runs node against the CLI script', () => {
    const [command, script, action] = electronViteBuildCommand('/repo', '/node')
    expect(command).toBe('/node')
    expect(script.replaceAll('\\', '/')).toBe('/repo/node_modules/electron-vite/bin/electron-vite.js')
    expect(action).toBe('build')
    expect(script).not.toContain('.bin')
  })
})

describe('two apps that find the bundle stale do not build at once', () => {
  it('keys the lock to the checkout and leaves other platforms unlocked', () => {
    const argv = ['node', 'x.mjs']
    expect(electronBuildLockCommand('/a', argv, 'linux')).toEqual(argv)
    const a = electronBuildLockCommand('/a', argv, 'darwin')
    expect(a.slice(0, 2)).toEqual(['lockf', '-k'])
    expect(a.slice(3)).toEqual(argv)
    expect(electronBuildLockCommand('/b', argv, 'darwin')[2]).not.toBe(a[2])
  })

  it('runs three locked commands one after another', async () => {
    const root = tempDirs.make('poutine-bundle-lock-')
    const log = join(root, 'log')
    const step = `echo start >> ${log}; sleep 0.2; echo end >> ${log}`
    // lockf is the macOS build lock. Other platforms run the command as it is (PORT-1).
    if (hostPlatform() !== 'darwin') {
      expect(electronBuildLockCommand(root, ['sh', '-c', step])).toEqual(['sh', '-c', step])
      return
    }
    await Promise.all([1, 2, 3].map(() => new Promise<void>((resolve, reject) => {
      const [cmd, ...args] = electronBuildLockCommand(root, ['sh', '-c', step], 'darwin')
      spawn(cmd, args).on('error', reject).on('exit', () => resolve())
    })))
    expect(splitLines(readFileSync(log, 'utf8').trim())).toEqual(['start', 'end', 'start', 'end', 'start', 'end'])
  })
})
