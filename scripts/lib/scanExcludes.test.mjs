import { execFileSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { isScanExcluded, scanExcludeGlobs, walkRepoFiles } from './scanExcludes.mjs'

const temp = useTempDirs('scan-excludes-')
let root
beforeEach(() => {
  root = temp.make()
})

const plant = (rel) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), '')
}

describe('the shared scan excludes (GH8)', () => {
  it('names every Python env, cache, build dir and vendored bundle once, as globs too', () => {
    for (const rel of ['src/node_modules/a.ts', 'python/.venv/lib/x.py', 'python/x/__pycache__/y.py', 'mac/H/.build/a.swift', 'ios/DerivedData/a.swift', 'tmp/a.ts', 'public/pyodide/pyodide.js', 'swift/PoutineIndexCore/Sources/CSQLite/sqlite3.c']) {
      expect(isScanExcluded(rel)).toBe(true)
    }
    for (const rel of ['src/app/a.ts', 'public/index.html', 'src/tests/helper.ts']) expect(isScanExcluded(rel)).toBe(false)
    expect(scanExcludeGlobs).toContain('**/node_modules/**')
    expect(scanExcludeGlobs).toContain('public/pyodide/**')
  })

  it('walks only the files the list and the caller do not exclude, never through a symlink', () => {
    for (const rel of ['src/a.ts', 'src/b.md', 'src/node_modules/c.ts', 'src/fixtures/d.ts', 'src/.cache/e.ts', 'public/pyodide/f.ts', 'public/g.ts']) plant(rel)
    symlinkSync(join(root, 'src'), join(root, 'public', 'linked'))
    const found = [...walkRepoFiles(root, ['src', 'public', 'missing'], { extensions: new Set(['.ts']), skipDirNames: ['fixtures'] })].map(({ rel }) => rel).sort()
    expect(found).toEqual(['public/g.ts', 'src/a.ts'])
  })

  it('in a git repo reads only tracked or untracked-not-ignored files, not a stale ignored build output', () => {
    execFileSync(gitBin, ['init', '-q'], { cwd: root })
    writeFileSync(join(root, '.gitignore'), 'stale/\n')
    for (const rel of ['src/kept.ts', 'stale/capacitor.config.ts']) plant(rel)
    const found = [...walkRepoFiles(root, ['.'], { extensions: new Set(['.ts']) })].map(({ rel }) => rel).sort()
    expect(found).toEqual(['src/kept.ts'])
  })
})
