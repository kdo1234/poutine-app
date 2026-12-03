import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import setup from './runTempRootGlobalSetup.mjs'
import { createRunTempRoot, ensurePrivateParent, envWithTempRoot, RUN_TEMP_PREFIX, runTempParent } from './runTempRoot.mjs'

const temp = useTempDirs()
const repo = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('createRunTempRoot', () => {
  it('points TMPDIR at a fresh folder, removes it with what is inside, and restores TMPDIR', () => {
    const env = { TMPDIR: tmpdir() }
    const root = createRunTempRoot(env)
    expect(env.TMPDIR).toBe(root.dir)
    expect(root.dir.length).toBeLessThan(70) // a unix socket path under it stays under 104 bytes
    expect(root.dir.includes(RUN_TEMP_PREFIX)).toBe(true)
    expect(root.dir.startsWith(realpathSync(runTempParent()))).toBe(true)
    writeFileSync(join(mkdtempSync(join(root.dir, 'leak-')), 'f'), 'x')
    temp.make()
    root.remove()
    expect(existsSync(root.dir)).toBe(false)
    expect(env.TMPDIR).toBe(tmpdir())
  })

  it('puts a run started inside a run beside it, so the folders and socket paths do not grow', () => {
    const outer = createRunTempRoot({}, runTempParent())
    try {
      const inner = runTempParent(outer.dir)
      expect(inner).toBe(join(outer.dir, '..'))
      const nested = createRunTempRoot({}, inner)
      try {
        expect(nested.dir.length).toBe(outer.dir.length)
        expect(join(nested.dir, '..')).toBe(join(outer.dir, '..'))
      } finally { nested.remove() }
    } finally { outer.remove() }
  })

  it('builds a child env without touching the parent env', () => {
    const root = createRunTempRoot({})
    try {
      expect(envWithTempRoot(root, { A: '1', TMPDIR: '/old' })).toEqual({ A: '1', TMPDIR: root.dir })
    } finally {
      root.remove()
    }
  })

  it('the global setup scopes process.env.TMPDIR and its teardown removes the folder', () => {
    const before = process.env.TMPDIR
    const teardown = setup()
    const dir = process.env.TMPDIR
    expect(dir).not.toBe(before)
    expect(existsSync(dir)).toBe(true)
    teardown()
    expect(existsSync(dir)).toBe(false)
    expect(process.env.TMPDIR).toBe(before)
  })
})

describe('ensurePrivateParent', () => {
  const dirs = useTempDirs()
  it('creates a missing parent as 0700 and accepts it', () => {
    const parent = join(dirs.make(), 'p')
    ensurePrivateParent(parent)
    if (process.platform !== 'win32') expect(statSync(parent).mode & 0o777).toBe(0o700)
    createRunTempRoot({}, parent).remove()
  })
  it('refuses a symlink, a file, and a group or other readable folder, and leaves them alone', () => {
    const base = dirs.make()
    const real = join(base, 'real')
    mkdirSync(real, { mode: 0o700 })
    symlinkSync(real, join(base, 'link'))
    writeFileSync(join(base, 'file'), 'x')
    const open = join(base, 'open')
    mkdirSync(open)
    chmodSync(open, 0o755)
    expect(() => ensurePrivateParent(join(base, 'link'))).toThrow(/symlink/)
    expect(() => ensurePrivateParent(join(base, 'file'))).toThrow()
    // Windows has no uid and does not enforce the unix mode bits this check reads (PORT-1).
    if (typeof process.getuid === 'function') {
      expect(() => ensurePrivateParent(open)).toThrow(/group or other/)
      expect(statSync(open).mode & 0o777).toBe(0o755)
    } else {
      ensurePrivateParent(open)
    }
  })
  it('refuses a folder owned by another uid', () => {
    const parent = join(dirs.make(), 'q')
    mkdirSync(parent, { mode: 0o700 })
    if (typeof process.getuid !== 'function') {
      ensurePrivateParent(parent)
      return
    }
    const uid = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid() + 1)
    try {
      expect(() => ensurePrivateParent(parent)).toThrow(/owned by uid/)
    } finally {
      uid.mockRestore()
    }
  })
})

describe('FU-TEMP-LEAKS wiring guard', () => {
  const setupFile = 'runTempRootGlobalSetup.mjs'
  it.each(['vitest.config.ts', 'vitest.perf.config.ts', 'playwright.config.ts', 'playwright.electron.config.ts', 'playwright.mobile.config.ts', 'playwright.ux-audit.config.ts'])(
    '%s runs the run temp folder global setup',
    (file) => expect(repo(file)).toContain(setupFile),
  )
  it('the Swift runner gives every step the run temp folder', () => {
    const text = repo('scripts/run-swift-tests.mjs')
    expect(text).toContain('createRunTempRoot')
    expect(text).toContain('envWithTempRoot(tempRoot)')
  })
})
