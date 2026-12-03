import { mkdirSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { slashPath } from '../domain/vaultPathIdentity'
import { describe, expect, it } from 'vitest'
import { codexCliExecutablePath } from '../../electron/codingAgentBinaries'
import { changedInstalled, installedChangeMessage, installedPaths, stampInstalled } from './installedBinaryGuard'
import { useTempDirs } from './tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-installed-guard-')

/** A fake install: a .bin folder whose link reaches a package file, and a pinned binary in its own folder. */
function fakeInstall() {
  const root = temp.make()
  const bin = join(root, '.bin')
  const tool = join(root, 'tool', 'cli.js')
  const pinned = join(root, 'vendor', 'bin', 'codex')
  mkdirSync(bin)
  mkdirSync(join(root, 'tool'))
  mkdirSync(join(root, 'vendor', 'bin'), { recursive: true })
  writeFileSync(tool, 'tool\n')
  symlinkSync(tool, join(bin, 'tool'))
  writeFileSync(pinned, 'real codex\n', { mode: 0o755 })
  // An installed folder is old. Windows' file clock steps about every 16 ms, so a rename or a new entry right after
  // these writes could otherwise leave a folder's time as it was.
  for (const folder of [bin, dirname(pinned)]) utimesSync(folder, new Date(0), new Date(0))
  return { bin, tool, pinned, paths: installedPaths(bin, [() => pinned, () => { throw new Error('not installed') }]) }
}

describe('installedBinaryGuard', () => {
  it('stamps the real node_modules/.bin and the pinned Codex CLI', () => {
    const paths = installedPaths()
    expect(paths.some((path) => slashPath(path).endsWith('/node_modules/.bin'))).toBe(true)
    expect(paths).toContain(codexCliExecutablePath())
  })

  it.each([
    ['nothing written', () => undefined, []],
    ['the pinned binary overwritten', (f: ReturnType<typeof fakeInstall>) => writeFileSync(f.pinned, 'stand-in\n'), ['pinned']],
    ['the pinned binary set aside and put back', (f: ReturnType<typeof fakeInstall>) => { renameSync(f.pinned, `${f.pinned}.aside`); renameSync(`${f.pinned}.aside`, f.pinned) }, ['pinnedDir']],
    ['a file a .bin link reaches written', (f: ReturnType<typeof fakeInstall>) => writeFileSync(f.tool, 'changed\n'), ['binLink']],
    ['a new .bin entry', (f: ReturnType<typeof fakeInstall>) => writeFileSync(join(f.bin, 'codex'), 'stand-in\n'), ['bin']],
  ] as const)('names what changed: %s', (_name, write, expected) => {
    const install = fakeInstall()
    const before = stampInstalled(install.paths)
    write(install)
    const named = { pinned: install.pinned, pinnedDir: dirname(install.pinned), bin: install.bin, binLink: join(install.bin, 'tool') }
    expect(changedInstalled(before).sort()).toEqual(expected.map((key) => named[key]).sort())
  })

  it('says how to fix a write', () => {
    expect(installedChangeMessage(['/x/node_modules/.bin'])).toMatch(/node_modules\/\.bin.*stand-in in a temp dir.*npm ci/)
  })
})
