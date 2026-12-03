import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fixedTimeWaitCount } from './testFixedWaits.mjs'
import { openTreeCountCache, treeCountSalt } from './treeCountCache.mjs'

const roots = []
function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'poutine-tree-counts-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const sleepy = 'await sleep(100)\n'
const quick = 'await run()\n'
const repo = () => ({ 'a.test.ts': sleepy, 'b.test.ts': quick })

/** One ratchet run over `files`: the real wait counter through the cache, saved like RAT-1 saves it. Only the counter parses. */
function run(file, files, salt = 'salt') {
  const parsed = []
  const cache = openTreeCountCache({ file, salt })
  const counted = Object.entries(files).map(([rel, text]) => cache.counts(rel, text, () => {
    parsed.push(rel)
    return fixedTimeWaitCount(text, rel)
  }))
  cache.save()
  return { counted, parsed, stats: cache.stats }
}

describe('openTreeCountCache', () => {
  it('counts every file on a cold run and re-parses none on a warm one', () => {
    const file = join(tempRoot(), 'deep', 'er', 'counts.json')
    const cold = run(file, repo())
    expect(cold.stats).toEqual({ reused: 0, counted: 2 })
    expect(cold.counted[0]).toBeGreaterThan(0)
    const warm = run(file, repo())
    expect(warm.stats).toEqual({ reused: 2, counted: 0 })
    expect(warm.parsed).toEqual([])
    expect(warm.counted).toEqual(cold.counted)
  })

  it('re-counts a changed file with its new count and leaves an unchanged one unparsed', () => {
    const file = join(tempRoot(), 'counts.json')
    const cold = run(file, repo())
    expect(cold.counted[1]).toBe(0)
    const edited = run(file, { ...repo(), 'b.test.ts': `${sleepy}${sleepy}` })
    expect(edited.stats).toEqual({ reused: 1, counted: 1 })
    expect(edited.parsed).toEqual(['b.test.ts'])
    expect(edited.counted[1]).toBe(2)
    expect(run(file, { ...repo(), 'b.test.ts': `${sleepy}${sleepy}` }).parsed).toEqual([])
  })

  it('keeps a moved file apart from its old path, because a counter reads the path', () => {
    const file = join(tempRoot(), 'counts.json')
    run(file, repo())
    expect(run(file, { 'c.test.ts': sleepy }).stats).toEqual({ reused: 0, counted: 1 })
  })

  it('ignores a store made under another salt', () => {
    const file = join(tempRoot(), 'counts.json')
    run(file, repo(), 'old counters')
    expect(run(file, repo(), 'new counters').stats).toEqual({ reused: 0, counted: 2 })
  })

  it('drops the counts of a file that left the repo', () => {
    const file = join(tempRoot(), 'counts.json')
    run(file, repo())
    run(file, { 'a.test.ts': sleepy })
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).counts)).toHaveLength(1)
  })

  it('treats a corrupt store as empty and rewrites it', () => {
    const file = join(tempRoot(), 'counts.json')
    writeFileSync(file, '{ not json')
    expect(run(file, repo()).stats).toEqual({ reused: 0, counted: 2 })
    expect(run(file, repo()).stats).toEqual({ reused: 2, counted: 0 })
  })

  it('never fails a run when the store cannot be written', () => {
    const root = tempRoot()
    // A file where the store's parent should be: both platforms refuse that write. A mode bit does not.
    const blocked = join(root, 'deep')
    writeFileSync(blocked, 'not a directory')
    expect(() => run(join(blocked, 'counts.json'), repo())).not.toThrow()
    expect(statSync(blocked).isFile()).toBe(true)
  })
})

describe('treeCountSalt', () => {
  it('moves when the entry counter, a module it imports (even over several lines) or the extra text changes, and not for any other file', () => {
    const root = tempRoot()
    const entry = join(root, 'counter.mjs')
    const imported = join(root, 'helper.mjs')
    const deeper = join(root, 'deeper.mjs')
    writeFileSync(entry, "import ts from 'typescript'\nimport {\n  helper,\n} from './helper.mjs'\nexport const a = helper\n")
    writeFileSync(imported, "export { deep as helper } from './deeper.mjs'\n")
    writeFileSync(deeper, 'export const deep = 1\n')
    const salt = (extra = '6.0') => treeCountSalt({ entry, extra })
    const first = salt()
    writeFileSync(join(root, 'unrelated.mjs'), 'export const b = 1\n')
    expect(salt()).toBe(first)
    expect(salt('6.1')).not.toBe(first)
    writeFileSync(deeper, 'export const deep = 2\n')
    const second = salt()
    expect(second).not.toBe(first)
    writeFileSync(entry, `${readFileSync(entry, 'utf8')}// changed\n`)
    expect(salt()).not.toBe(second)
  })
})
