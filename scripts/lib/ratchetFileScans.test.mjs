import { spawnSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { addedLinesOfDiff, ratchetRises, ratchetStep } from './ratchetFileScans.mjs'

const base = mkdtempSync(join(tmpdir(), 'ratchet-scans-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const git = (cwd, ...args) => spawnSync(gitBin, args, { cwd, encoding: 'utf8' })
/** Every file the test repos hold now, by absolute path: the ratchet step reads these instead of the disk. */
const written = new Map()
const write = (cwd, rel, text) => {
  mkdirSync(dirname(join(cwd, rel)), { recursive: true })
  writeFileSync(join(cwd, rel), text)
  written.set(join(cwd, rel), text)
}
/** A repo with one committed file per entry of `committed`, then `edits` written over the working tree. */
function repo(name, committed, edits) {
  const cwd = join(base, name)
  mkdirSync(cwd)
  git(cwd, 'init', '-q')
  git(cwd, 'config', 'user.email', 'a@b.c')
  git(cwd, 'config', 'user.name', 'n')
  write(cwd, 'config/ratchet-policy.json', JSON.stringify({ size: ['app-tsx-lines'] }))
  for (const [rel, text] of Object.entries(committed)) write(cwd, rel, text)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-qm', 'base')
  for (const [rel, text] of Object.entries(edits)) write(cwd, rel, text)
  return cwd
}

describe('ratchetRises', () => {
  it.each([
    ['empty-catch', 'src/a.ts', 'try { f() } catch {}\n'],
    ['catch-default-return', 'electron/a.ts', 'function f() { try { g() } catch { return null } }\n'],
    ['noop-promise-catch', 'scripts/a.mjs', 'p.catch(() => undefined)\n'],
    ['swift-try-question', 'swift/P/A.swift', 'let d = try? f()\n'],
    ['python-except-pass', 'sandbox/a/b.py', 'except OSError: pass\n'],
  ])('names the line of a swallowed error a change added: %s', (name, rel, line) => {
    expect(ratchetRises(rel, 'const a = 1\n', `const a = 1\n${line}`, addedLinesOfDiff('@@ -1,0 +2,1 @@'))).toEqual([{ name, rel, from: 0, to: 1, lines: [2] }])
    expect(ratchetRises(rel.replace(/^[a-z]+\//u, 'vendor/'), 'const a = 1\n', `const a = 1\n${line}`)).toEqual([])
  })

  it('reports nothing when the count stays or falls, or the file is out of the ratchet scope', () => {
    expect(ratchetRises('src/components/A.tsx', '<p>Hello there</p>', '<p>{x}</p>')).toEqual([])
    expect(ratchetRises('docs/x.md', '', '<p>Hello there</p>')).toEqual([])
  })

  it('names a then outside a lazy import and a waitForTimeout in a test', () => {
    expect(ratchetRises('src/a.ts', 'load()\n', 'load()\nfoo().then(use)\nimport("./m").then(go)\n')[0]).toMatchObject({ name: 'then-outside-lazy-import', lines: [2] })
    expect(ratchetRises('tests/a.test.ts', '', 'await page.wait' + 'ForTimeout(5)\n')[0]).toMatchObject({ name: 'playwright-wait-for-timeout', lines: [1] })
  })
})

/** The fail-fast ratchet check over a test repo's working tree against its HEAD. */
const step = (cwd, files) => ratchetStep({
  files,
  git: async (args) => { const result = git(cwd, ...args); return { code: result.status, stdout: result.stdout } },
  read: (rel) => written.get(join(cwd, rel)),
})

describe('fail-fast ratchet step', () => {
  it('fails a strict rise with the file and line, and only warns for a size ratchet', async () => {
    const cwd = repo('strict', { 'src/a.ts': 'const a = 1\n', 'src/App.tsx': 'x\n' }, {
      'src/a.ts': 'const a = 1\nfoo().then(use)\n',
      'src/App.tsx': 'x\ny\nz\n',
    })
    const result = await step(cwd, ['src/a.ts', 'src/App.tsx'])
    expect(result.ok).toBe(false)
    expect(result.text).toContain('ratchet `then-outside-lazy-import` rose 0 -> 1 in src/a.ts: line 2')
    expect(result.text).not.toContain('app-tsx-lines')
    expect(result.warnings).toEqual(['ratchet `app-tsx-lines` rose 1 -> 3 in src/App.tsx: line 2, 3 (size pin: warning only)'])
  })

  it('passes a clean change and an untracked new file counts from zero', async () => {
    const cwd = repo('clean', { 'src/a.ts': 'const a = 1\n' }, { 'src/a.ts': 'const a = 2\n', 'tests/new.test.ts': 'await page.wait' + 'ForTimeout(1)\n' })
    expect((await step(cwd, ['src/a.ts'])).ok).toBe(true)
    expect((await step(cwd, ['tests/new.test.ts'])).text).toContain('`playwright-wait-for-timeout` rose 0 -> 1 in tests/new.test.ts: line 1')
  })

  it('measures only the files a ratchet pattern matches: a file no pattern matches is never read or diffed', async () => {
    const cwd = repo('filter', { 'src/a.ts': 'const a = 1\n' }, {})
    // These files do not exist: reading one would throw, so a passing step proves the filter skipped them.
    const unrelated = Array.from({ length: 300 }, (_, index) => `docs/missing-${index}.md`)
    const started = performance.now()
    expect((await step(cwd, unrelated)).ok).toBe(true)
    expect(performance.now() - started).toBeLessThan(250)
  })
})
