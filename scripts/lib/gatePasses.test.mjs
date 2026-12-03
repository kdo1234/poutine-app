import { execFileSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearTestFilePasses, findTestFilePasses, fullRunDue, mergeTestFilePasses, noteFullRun, passStore, passesKeptPerStep, passesKeptPerTestFile, recordPass, readsOutsideImports, recordTestFilePasses, snapshotPath, stepInputs, unchangedLine } from './gatePasses.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

let repo
let dir

function write(path, text) {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

function commit(files) {
  for (const [path, text] of Object.entries(files)) write(path, text)
  execFileSync(gitBin, ['add', '-A'], { cwd: repo })
  execFileSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'change'], { cwd: repo })
}

const pieces = {
  tsc: { id: 'tsc', command: 'node', args: ['<checkout>/node_modules/typescript/bin/tsc', '-b'], inputs: stepInputs.js },
  swift: { id: 'swift', command: '<checkout>/scripts/heavy-run.sh', args: ['--packages', 'swift/Core'], inputs: stepInputs.swift },
  sim: { id: 'ios:simulator', command: 'node', args: ['scripts/mobile-simulator-build-check.mjs'], inputs: stepInputs.simulator },
  vitest: { id: 'vitest', command: 'node', args: ['vitest.mjs', 'run', '--outputFile.json=<log>/vitest.json'], inputs: stepInputs.all },
}

/** A store for one gate run whose checkout and log folder paths appear in the piece's command. */
function store(env = {}, logDir = temp.make('poutine-gate-passes-log-')) {
  const runStore = passStore({ root: repo, logDir, dir, env })
  const jsonText = (path) => JSON.stringify(path).slice(1, -1)
  const concrete = (piece) => JSON.parse(JSON.stringify(piece).replaceAll('<checkout>', jsonText(repo)).replaceAll('<log>', jsonText(logDir)))
  return {
    reason: runStore.reason,
    hit: (piece) => runStore.lookup(piece, runStore.keyFor(concrete(piece))),
    pass: (piece) => runStore.record(piece, runStore.keyFor(concrete(piece))),
  }
}

beforeEach(() => {
  repo = temp.make('poutine-gate-passes-')
  dir = join(repo, 'node_modules', '.cache', 'poutine-gate', 'passes')
  execFileSync(gitBin, ['init', '-q'], { cwd: repo })
  write('node_modules/.package-lock.json', '{"lockfileVersion":3}')
  commit({
    '.gitignore': 'node_modules/\n',
    'package.json': '{}',
    'scripts/gate.mjs': 'export {}\n',
    'scripts/lib/gatePasses.mjs': 'export {}\n',
    'src/a.ts': 'export const a = 1\n',
    'src/a.test.ts': 'it.todo("a")\n',
    'swift/Core/Package.resolved': '{}',
    'swift/Core/Sources/A.swift': 'let a = 1\n',
    'docs/guide.md': '# Guide\n',
  })
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

describe('gate pass reuse', () => {
  it('reuses a recorded pass in a later run with another log folder, and misses before the first pass', async () => {
    const first = store()
    expect(first.reason).toBe('')
    expect(await first.hit(pieces.tsc)).toBeNull()
    first.pass(pieces.tsc)
    const record = await store().hit(pieces.tsc)
    expect(record).not.toBeNull()
    expect(unchangedLine('tsc', record)).toMatch(/^PASS tsc {16}unchanged since \d{4}-\d\d-\d\d \d\d:\d\d UTC \([0-9a-f]{10}\)$/u)
  })

  it.each([
    ['a Markdown change', { 'docs/guide.md': '# Changed\n' }, { tsc: true, swift: true, sim: false, vitest: false }],
    ['a test file change', { 'src/a.test.ts': 'it.todo("b")\n' }, { tsc: false, swift: true, sim: true, vitest: false }],
    ['a Swift change', { 'swift/Core/Sources/A.swift': 'let a = 2\n' }, { tsc: true, swift: false, sim: false, vitest: false }],
    ['a Package.resolved change', { 'swift/Core/Package.resolved': '{"pins":[]}' }, { tsc: true, swift: false, sim: false, vitest: false }],
    ['a source change', { 'src/a.ts': 'export const a = 2\n' }, { tsc: false, swift: true, sim: false, vitest: false }],
    ['a gate code change', { 'scripts/lib/gatePasses.mjs': 'export const x = 1\n' }, { tsc: false, swift: false, sim: false, vitest: false }],
  ])('after %s, reuses only the steps whose inputs did not change', async (_name, files, reused) => {
    const before = store()
    for (const piece of Object.values(pieces)) before.pass(piece)
    commit(files)
    const after = store()
    const hits = Object.fromEntries(await Promise.all(Object.entries(pieces).map(async ([name, piece]) => [name, (await after.hit(piece)) !== null])))
    expect(hits).toEqual(reused)
  })

  it('reuses the code checks after a hand-written docs change, and not after a source change', async () => {
    const narrow = {
      code: { id: 'checks', command: 'node', args: ['checks'], inputs: stepInputs.code },
      docs: { id: 'checks:docs', command: 'node', args: ['checks'], inputs: stepInputs.all },
    }
    const hits = async () => {
      const after = store()
      return Object.fromEntries(await Promise.all(Object.entries(narrow).map(async ([name, piece]) => [name, (await after.hit(piece)) !== null])))
    }
    const before = store()
    for (const piece of Object.values(narrow)) before.pass(piece)
    commit({ 'docs/guide.md': '# Changed\n' })
    expect(await hits()).toEqual({ code: true, docs: false })
    commit({ 'src/a.ts': 'export const a = 4\n' })
    expect(await hits()).toEqual({ code: false, docs: false })
  })

  it('misses when the command changes or the installed dependencies change', async () => {
    store().pass(pieces.tsc)
    expect(await store().hit({ ...pieces.tsc, args: [...pieces.tsc.args, '--force'] })).toBeNull()
    write('node_modules/.package-lock.json', '{"lockfileVersion":3,"packages":{}}')
    expect(await store().hit(pieces.tsc)).toBeNull()
  })

  it.each([
    ['POUTINE_GATE_FULL=1', () => ({ POUTINE_GATE_FULL: '1' }), 'POUTINE_GATE_FULL=1'],
    ['an unstaged edit', () => { write('src/a.ts', 'export const a = 3\n'); return {} }, 'the tree has changes against HEAD'],
    ['an untracked file', () => { write('src/new.ts', ''); return {} }, 'the tree has changes against HEAD'],
    ['no installed lockfile', () => { rmSync(join(repo, 'node_modules/.package-lock.json')); return {} }, 'cannot be hashed'],
  ])('never reuses or records with %s', async (_name, arrange, reason) => {
    store().pass(pieces.tsc)
    const env = arrange()
    const off = store(env)
    expect(off.reason).toContain(reason)
    expect(await off.hit(pieces.tsc)).toBeNull()
    off.pass(pieces.vitest)
    expect(existsSync(join(dir, 'vitest.json'))).toBe(false)
  })

  it('runs the step when the record file is unreadable or cannot be written, and keeps the newest passes per step', async () => {
    expect(recordPass(join(repo, 'package.json'), 'tsc', 'key')).toBe(false)
    store().pass(pieces.tsc)
    writeFileSync(join(dir, 'tsc.json'), '{not json')
    expect(await store().hit(pieces.tsc)).toBeNull()
    for (let index = 0; index <= passesKeptPerStep; index += 1) recordPass(dir, 'x', `key-${index}`)
    const kept = JSON.parse(readFileSync(join(dir, 'x.json'), 'utf8')).map((record) => record.key)
    expect(kept).toHaveLength(passesKeptPerStep)
    expect(kept[0]).toBe(`key-${passesKeptPerStep}`)
  })
})

describe('related-run pass reuse per test file', () => {
  /** The keys, reused files and a recorder of one store over src/a.test.ts (keyed on its imports) and src/guard.test.ts (on the whole tree). */
  const fileStore = (env = {}) => {
    const runStore = passStore({ root: repo, logDir: temp.make('poutine-gate-passes-log-'), dir, env })
    const keys = runStore.testFileKeys('vitest', [['src/a.test.ts', ['src/a.test.ts', 'src/a.ts']], ['src/guard.test.ts', null]], '--project=!slow*')
    return { keys, reused: [...runStore.findTestFiles('vitest', keys).keys()], pass: (files) => runStore.recordTestFiles('vitest', keys, files) }
  }

  it('reuses a test file while the files it imports are unchanged, and a whole-tree file only on the same tree', () => {
    expect(fileStore().reused).toEqual([])
    fileStore().pass(['src/a.test.ts', 'src/guard.test.ts', 'src/unselected.test.ts'])
    expect(fileStore().reused).toEqual(['src/a.test.ts', 'src/guard.test.ts'])
    commit({ 'docs/guide.md': '# Guide 2\n', 'swift/Core/Sources/A.swift': 'let a = 2\n' })
    expect(fileStore().reused).toEqual(['src/a.test.ts'])
    commit({ 'src/a.ts': 'export const a = 3\n' })
    expect(fileStore().reused).toEqual([])
  })

  it.each([
    ['the vitest setup', { 'src/test/setup.ts': 'export {}\n' }],
    ['the gate code', { 'scripts/lib/gatePasses.mjs': 'export const x = 1\n' }],
  ])('runs every test file again after a change to %s', (_name, files) => {
    fileStore().pass(['src/a.test.ts'])
    commit(files)
    expect(fileStore().reused).toEqual([])
  })

  it('records only the files that passed, never reuses with POUTINE_GATE_FULL=1, and keeps the newest passes per file', () => {
    fileStore().pass(['src/guard.test.ts'])
    expect(fileStore().reused).toEqual(['src/guard.test.ts'])
    const full = fileStore({ POUTINE_GATE_FULL: '1' })
    expect([full.keys.size, full.reused]).toEqual([2, []])
    full.pass(['src/a.test.ts'])
    expect(fileStore().reused).toEqual(['src/a.test.ts', 'src/guard.test.ts'])
    for (let index = 0; index <= passesKeptPerTestFile; index += 1) recordTestFilePasses(dir, 'x', new Map([['t.test.ts', `key-${index}`]]), ['t.test.ts'])
    const kept = JSON.parse(readFileSync(join(dir, 'x-files.json'), 'utf8'))['t.test.ts'].map((record) => record.key)
    expect(kept).toEqual(Array.from({ length: passesKeptPerTestFile }, (_, index) => `key-${passesKeptPerTestFile - index}`))
    writeFileSync(join(dir, 'vitest-files.json'), '{not json')
    expect(fileStore().reused).toEqual([])
  })
})

describe('sharing test file passes between worktrees', () => {
  it('finds a pass recorded in another store by its key only, keeps the newest per file and adds nothing twice', () => {
    const other = join(temp.make(), 'passes'); const mine = join(temp.make(), 'passes')
    recordTestFilePasses(other, 'vitest', new Map([['a.test.ts', 'k1'], ['b.test.ts', 'k2']]), ['a.test.ts', 'b.test.ts'])
    recordTestFilePasses(mine, 'vitest', new Map([['a.test.ts', 'k0']]), ['a.test.ts'])
    expect(mergeTestFilePasses(mine, [other])).toBe(2)
    expect([...findTestFilePasses(mine, 'vitest', new Map([['a.test.ts', 'k0'], ['b.test.ts', 'k2']])).keys()]).toEqual(['a.test.ts', 'b.test.ts'])
    expect(findTestFilePasses(mine, 'vitest', new Map([['a.test.ts', 'changed-import']])).size).toBe(0)
    expect(mergeTestFilePasses(mine, [other])).toBe(0)
    expect(mergeTestFilePasses(mine, [join(temp.make(), 'missing')])).toBe(0)
  })
})

describe('what a test file pass is keyed on', () => {
  const logDir = () => temp.make('poutine-gate-passes-log-')
  const recordAll = (files, projects, passed) => {
    const runStore = passStore({ root: repo, logDir: logDir(), dir, env: {} })
    runStore.recordTestFiles('vitest', runStore.testFileKeys('vitest', files, projects), passed)
  }
  const reusedNow = (files, projects) => {
    const runStore = passStore({ root: repo, logDir: logDir(), dir, env: {} })
    return [...runStore.findTestFiles('vitest', runStore.testFileKeys('vitest', files, projects)).keys()]
  }

  it('runs a test again when a file two imports away changes (a planted change in a dependency)', () => {
    commit({ 'src/deep.ts': 'export const deep = 1\n', 'src/a.ts': "import { deep } from './deep'\nexport const a = deep\n" })
    const files = [['src/a.test.ts', ['src/a.test.ts', 'src/a.ts', 'src/deep.ts']]]
    recordAll(files, 'p', ['src/a.test.ts'])
    expect(reusedNow(files, 'p')).toEqual(['src/a.test.ts'])
    commit({ 'src/deep.ts': 'export const deep = 2\n' })
    expect(reusedNow(files, 'p')).toEqual([])
  })

  it('keys a test on its snapshot file, and a test that reads repo files outside its imports on the whole tree', () => {
    commit({ 'src/__snapshots__/a.test.ts.snap': 'one\n', 'src/walk.test.ts': "import { readFileSync } from 'node:fs'\nreadFileSync(new URL('../x.json', import.meta.url))\n" })
    const files = [['src/a.test.ts', ['src/a.test.ts', 'src/a.ts']], ['src/walk.test.ts', ['src/walk.test.ts']]]
    recordAll(files, 'p', ['src/a.test.ts', 'src/walk.test.ts'])
    expect(reusedNow(files, 'p')).toEqual(['src/a.test.ts', 'src/walk.test.ts'])
    commit({ 'docs/guide.md': '# Other\n' })
    expect(reusedNow(files, 'p')).toEqual(['src/a.test.ts'])
    commit({ 'src/__snapshots__/a.test.ts.snap': 'two\n' })
    expect(reusedNow(files, 'p')).toEqual([])
  })

  it.each([
    ["readFileSync(join(repoRoot, 'a.json'))", true],
    ["readFileSync(fileURLToPath(new URL('./x.json', import.meta.url)))", true],
    ["execFileSync('git', ['ls-files'])", true],
    ["expect(x).toMatchFileSnapshot('./y.txt')", true],
    ["const t = mkdtempSync(join(tmpdir(), 'x')); readFileSync(join(t, 'a.json'))", false],
    ['expect(add(1, 2)).toBe(3)', false],
  ])('classifies %s as reading outside its imports: %s', (text, expected) => {
    expect(readsOutsideImports(text)).toBe(expected)
  })

  it('runs a test again on another Node version', () => {
    const files = [['src/a.test.ts', ['src/a.test.ts', 'src/a.ts']]]
    recordAll(files, 'p', ['src/a.test.ts'])
    const real = process.version
    Object.defineProperty(process, 'version', { value: 'v0.0.1', configurable: true })
    try {
      expect(reusedNow(files, 'p')).toEqual([])
    } finally {
      Object.defineProperty(process, 'version', { value: real, configurable: true })
    }
    expect(reusedNow(files, 'p')).toEqual(['src/a.test.ts'])
  })

  it('names the snapshot file beside a test', () => {
    expect(snapshotPath('src/a/b.test.ts')).toBe('src/a/__snapshots__/b.test.ts.snap')
    expect(snapshotPath('b.test.ts')).toBe('__snapshots__/b.test.ts.snap')
  })

  it('makes the full run due until one passes, then for the hours given, and clears on a failure', () => {
    mkdirSync(dir, { recursive: true })
    const now = new Date('2026-11-02T10:00:00Z')
    expect(fullRunDue(dir, 24, now)).toBe(true)
    noteFullRun(dir, now)
    expect(fullRunDue(dir, 24, new Date('2026-11-03T09:00:00Z'))).toBe(false)
    expect(fullRunDue(dir, 24, new Date('2026-11-03T10:00:01Z'))).toBe(true)
    recordTestFilePasses(dir, 'vitest', new Map([['t.test.ts', 'k']]), ['t.test.ts'])
    clearTestFilePasses(dir, 'vitest')
    expect(JSON.parse(readFileSync(join(dir, 'vitest-files.json'), 'utf8'))).toEqual({})
    expect(fullRunDue(dir, 24, now)).toBe(true)
  })
})
