import { describe, expect, it } from 'vitest'
import { bundleHashLines, commitsMissingSnapshotTrailer, isCoordinatorCommit, proofStart, titleDiff, titleLines } from './cfg-proof.mjs'
import { isSnapshotPath } from '../lib/snapshotPaths.mjs'

describe('cfg-proof', () => {
  it('names the paths a Snapshot-Change trailer must explain', () => {
    for (const path of ['shared/contracts/merge/cases.json', 'src/domain/__snapshots__/x.snap', 'tests/fixtures/cfg-golden/task/golden.toml']) expect(isSnapshotPath(path)).toBe(true)
    for (const path of ['src/domain/objectSchemas.ts', 'tests/fixtures/demo-vault/task/task_a.toml']) expect(isSnapshotPath(path)).toBe(false)
  })

  it('reports a commit that touches a snapshot path with no Snapshot-Change trailer', () => {
    const commits = [
      { hash: 'aaa', files: ['shared/contracts/merge/cases.json'], trailers: 'Plan-Item: CFG-A1' },
      { hash: 'bbb', files: ['shared/contracts/merge/cases.json'], trailers: 'Plan-Item: CFG-A1\nSnapshot-Change: new case' },
      { hash: 'ccc', files: ['src/a.ts'], trailers: '' },
    ]
    expect(commitsMissingSnapshotTrailer(commits)).toEqual([{ hash: 'aaa', paths: ['shared/contracts/merge/cases.json'], explained: false }])
  })

  it('counts a removed test title once per missing copy', () => {
    expect(titleDiff(['a :: x', 'a :: x', 'b :: y'], ['a :: x', 'c :: z'])).toEqual({ removed: ['a :: x', 'b :: y'], added: 1 })
  })

  it('lists titles as path :: name, sorted, relative to the root', () => {
    expect(titleLines([{ file: '/r/src/b.test.ts', name: 'two' }, { file: '/r/src/a.test.ts', name: 'one' }], '/r')).toEqual(['src/a.test.ts :: one', 'src/b.test.ts :: two'])
  })

  it('writes a title with a newline as one line', () => {
    expect(titleLines([{ file: '/r/a.test.ts', name: 'x > f() {\n  return 1\n}' }], '/r')).toEqual(['a.test.ts :: x > f() {\\n  return 1\\n}'])
  })

  it('knows the coordinator commits: the pin commit, a pins-only change, a CFG-fix unit, and nothing else', () => {
    expect(isCoordinatorCommit({ subject: 'fix: the ratchet pins are what the tip measures', files: ['config/x.json'], trailers: 'Plan-Item: TIP-GATE-PINS' })).toBe(true)
    expect(isCoordinatorCommit({ subject: 'chore: pins', files: ['config/principle-ratchets.json'], trailers: '' })).toBe(true)
    expect(isCoordinatorCommit({ subject: 'fix: a red gate', files: ['src/a.ts'], trailers: 'Plan-Item: CFG-fix-1' })).toBe(true)
    expect(isCoordinatorCommit({ subject: 'fix: a card', files: ['src/a.ts', 'config/principle-ratchets.json'], trailers: 'Plan-Item: CFG-E1' })).toBe(false)
  })

  it('starts pins and titles from the newest coordinator commit, else from <prev>', () => {
    const pins = { hash: 'p', subject: 'fix: the ratchet pins are what the tip measures', files: ['config/principle-ratchets.json'], trailers: '' }
    const fix = { hash: 'f', subject: 'fix: a red gate', files: ['src/a.ts'], trailers: 'Plan-Item: CFG-fix-1' }
    const card = { hash: 'c', subject: 'fix: a card', files: ['src/b.ts'], trailers: 'Plan-Item: CFG-E1' }
    expect(proofStart('prev', [pins, fix, card])).toEqual({ pinBase: 'f', titleBases: ['f', 'p', 'prev'] })
    expect(proofStart('prev', [card])).toEqual({ pinBase: 'prev', titleBases: ['prev'] })
  })

  it('never compares HEAD with itself: a coordinator commit at HEAD is not a baseline', () => {
    const fix = { hash: 'f', subject: 'fix: a red gate', files: ['src/a.ts'], trailers: 'Plan-Item: CFG-fix-1' }
    const head = { hash: 'h', subject: 'fix: this run', files: ['src/c.ts'], trailers: 'Plan-Item: CFG-fix-2' }
    expect(proofStart('prev', [fix, head], 'h')).toEqual({ pinBase: 'f', titleBases: ['f', 'prev'] })
    expect(proofStart('prev', [head], 'h')).toEqual({ pinBase: 'prev', titleBases: ['prev'] })
  })

  it('prints each generated Swift bundle on its own line, absent where a revision lacks it, and never as a problem (L3)', () => {
    const bundles = [{ label: 'merge bundle', path: 'm' }, { label: 'index bundle', path: 'i' }]
    const files = { 'a:m': 'one', 'b:m': 'one', 'a:i': 'old index', 'b:i': 'new index' }
    const lines = bundleHashLines(bundles, (bundle, rev) => files[`${rev}:${bundle.path}`] ?? null, 'a', 'b')
    expect(lines).toHaveLength(2)
    const [merge, index] = lines.map((line) => line.split(' sha256: ')[1].split(' -> '))
    expect(merge[0]).toBe(merge[1])
    expect(index[0]).not.toBe(index[1])
    expect(bundleHashLines(bundles, () => null, 'a', 'b')[1]).toBe('index bundle sha256: absent -> absent')
  })
})
