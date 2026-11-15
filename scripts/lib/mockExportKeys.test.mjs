import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { mockExportKeyProblems, mockFactories, moduleExports } from './mockExportKeys.mjs'

const temp = useTempDirs('mock-export-keys-')
let root
beforeEach(() => {
  root = temp.make()
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'chrome.tsx'), 'export function HeaderSummary() { return null }\nexport const PinAction = () => null\n')
  writeFileSync(join(root, 'src', 'chat.tsx'), "export function AssistantChat() { return null }\nexport * from './chrome'\nexport type ChatProps = { id: string }\n")
  writeFileSync(join(root, 'src', 'ai.ts'), "export * from 'some-package'\n")
})

const write = (name, text) => {
  const path = join(root, 'src', name)
  writeFileSync(path, text)
  return path
}

describe('mock-export-keys (W11)', () => {
  it('reads exports through relative export *, and gives up when a package cannot be resolved', () => {
    expect([...moduleExports(join(root, 'src', 'chat.tsx'))].sort()).toEqual(['AssistantChat', 'ChatProps', 'HeaderSummary', 'PinAction'])
    expect(moduleExports(join(root, 'src', 'ai.ts'))).toBeNull()
  })

  it('checks a package mock, and a file that export * from that package', () => {
    const pkg = join(root, 'node_modules', 'demo-pkg')
    mkdirSync(pkg, { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'demo-pkg', types: 'index.d.ts', module: 'index.js' }))
    writeFileSync(join(pkg, 'index.d.ts'), 'export declare function Real(): void\nexport declare const Pin: number\n')
    writeFileSync(join(pkg, 'index.js'), 'export const historyState$ = 1\n')
    writeFileSync(join(root, 'src', 'bridge.ts'), "export function Local() { return 1 }\nexport * from 'demo-pkg'\n")
    const direct = write('direct.test.ts', "vi.mock('demo-pkg', () => ({ Real: 1, historyState$: 1, Gone: 2 }))\n")
    const via = write('via.test.ts', "vi.mock('./bridge', () => ({ Local: 1, Pin: 1, Gone: 2 }))\n")
    const problems = mockExportKeyProblems(root, [direct, via])
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(/vi\.mock\('demo-pkg'\) stubs Gone, which \S*demo-pkg\S* does not export/u)
    expect(problems[1]).toMatch(/vi\.mock\('\.\/bridge'\) stubs Gone, which src\/bridge\.ts does not export/u)
    expect([...moduleExports(join(root, 'src', 'bridge.ts'))].sort()).toEqual(['Local', 'Pin', 'Real', 'historyState$'])
  })

  it('finds the keys of arrow, block and spread factories', () => {
    const text = [
      "vi.mock('./a', () => ({ One: 1, 'Two': 2, __esModule: true }))",
      "vi.mock('./b', async (importOriginal) => ({ ...(await importOriginal()), Three: 3 }))",
      "vi.doMock('./c', () => { const x = 1; return { Four: x } })",
      "vi.mock('./d')",
      "vi.mock(import('./e'), async (importOriginal) => ({ ...(await importOriginal()), Five: 5 }))",
    ].join('\n')
    expect(mockFactories(join(root, 'src', 'x.test.ts'), text).map(({ specifier, keys }) => [specifier, keys])).toEqual([
      ['./a', ['One', 'Two']],
      ['./b', ['Three']],
      ['./c', ['Four']],
      ['./e', ['Five']],
    ])
  })

  it('fails on a key the real module does not export (a bad example), and passes the right module', () => {
    const drifted = write('panel.test.tsx', "vi.mock('./chat', () => ({ AssistantChat: () => null, DeleteAction: () => null }))\n")
    const fixed = write('fixed.test.tsx', "vi.mock('./chrome', async (orig) => ({ ...(await orig()), HeaderSummary: () => null }))\nvi.mock('./ai', () => ({ Anything: 1 }))\n")
    const problems = mockExportKeyProblems(root, [drifted, fixed])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^mock-export-keys: src\/panel\.test\.tsx:1 vi\.mock\('\.\/chat'\) stubs DeleteAction, which src\/chat\.tsx does not export/u)
  })
})
