import { describe, expect, it } from 'vitest'
import { coveredElsewhereProblems, filesWithoutSiblingTest, isTypesOnlySource, repoCoveredElsewhereProblems } from './siblingTests.mjs'

describe('files-without-sibling-test (V10)', () => {
  it('names a production file with no test beside it, and only that one', () => {
    expect(filesWithoutSiblingTest([
      'src/domain/a.ts', 'src/domain/a.test.ts',
      'src/components/B.tsx', 'src/components/B.test.tsx',
      'electron/c.ts', 'electron/c.test.tsx',
      'src/domain/untested.ts',
      'electron/other/untested.ts', 'electron/untested.test.ts',
      'src/types.d.ts', 'src/test/helper.ts', 'src/a.generated.ts', 'electron/testFixtures/f.ts', 'scripts/x.ts', 'src/a.css',
    ])).toEqual(['src/domain/untested.ts', 'electron/other/untested.ts'])
  })

  it('counts real logic only: a types-only file is out, and a file tested through another test is out', () => {
    const types = { rel: 'src/domain/types.ts', text: 'export interface A { n: number }\nexport type B = string\n' }
    const listed = { rel: 'src/domain/listed.ts', text: 'export const listed = 1\n' }
    const logic = { rel: 'src/domain/logic.ts', text: 'export const logic = 1\n' }
    expect(filesWithoutSiblingTest([types, listed, logic], { coveredElsewhere: [listed.rel] })).toEqual([logic.rel])
    expect(filesWithoutSiblingTest([listed, logic])).toEqual([listed.rel, logic.rel])
  })

  it('treats types, type-only imports and ambient declarations as types-only, and values as logic', () => {
    const cases = [
      ['src/a.ts', 'export interface A { n: number }\nexport type B = A\n', true],
      ['src/a.ts', 'import type { A } from "./a"\nexport type { A }\n', true],
      ['src/a.ts', 'import { type A } from "./a"\n', true],
      ['src/a.ts', 'export type { A } from "./a"\n', true],
      ['src/a.ts', 'export type * from "./a"\n', true],
      ['src/a.ts', 'declare const a: number\ndeclare function f(): void\n', true],
      ['src/a.ts', 'const enum E { A }\n', true],
      ['src/a.ts', 'namespace N { export type T = 1 }\n', true],
      ['src/a.ts', 'export {}\n', true],
      ['src/a.ts', '', true],
      ['src/a.ts', 'export const n = 1\n', false],
      ['src/a.ts', 'export enum E { A }\n', false],
      ['src/a.ts', 'import { a } from "./a"\n', false],
      ['src/a.ts', 'import "./a"\n', false],
      ['src/a.ts', 'export { a } from "./a"\n', false],
      ['src/a.ts', 'export { type A, b } from "./a"\n', false],
      ['src/a.ts', 'export * from "./a"\n', false],
      ['src/a.ts', 'export function f() { return 1 }\n', false],
      ['src/a.ts', 'namespace N { export const n = 1 }\n', false],
      ['src/a.tsx', 'export const View = () => null\n', false],
    ]
    expect(cases.map(([rel, text]) => isTypesOnlySource(rel, text))).toEqual(cases.map((row) => row[2]))
  })

  it('the covered-elsewhere list only shrinks, and a stale entry must come off', () => {
    const logic = (rel) => ({ rel, text: 'export const n = 1\n' })
    const types = { rel: 'src/domain/types.ts', text: 'export type T = 1\n' }
    const files = [logic('src/domain/a.ts'), logic('src/domain/b.ts'), types, { rel: 'src/domain/a.test.ts', text: '' }]
    expect(coveredElsewhereProblems(['src/domain/b.ts'], { files, committed: ['src/domain/a.ts', 'src/domain/b.ts'] })).toEqual([])
    expect(coveredElsewhereProblems(['src/domain/a.ts', 'src/domain/c.ts'], { files, committed: ['src/domain/a.ts'] })).toEqual([
      'src/domain/a.ts: has a sibling test; remove it',
      'src/domain/c.ts: not in the scan; remove it',
      'src/domain/c.ts: the covered-elsewhere list may only shrink',
    ])
    expect(coveredElsewhereProblems([types.rel], { files, committed: [types.rel] })).toEqual([
      'src/domain/types.ts: types-only; the counter already skips it; remove it',
    ])
    expect(coveredElsewhereProblems(['src/domain/b.ts', 'src/domain/a.ts'], {
      files: [logic('src/domain/a.ts'), logic('src/domain/b.ts')],
      committed: null,
    })).toEqual(['covered-elsewhere list is not sorted'])
  })

  it('the checked-in covered-elsewhere list matches this tree', () => {
    expect(repoCoveredElsewhereProblems()).toEqual([])
  })
})
