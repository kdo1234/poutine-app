import { describe, expect, it } from 'vitest'
import { rewriteFixtureSource } from './record-fixtures.mjs'

describe('record fixture codemod', () => {
  it('moves a local record builder onto the shared fixture and keeps its defaults', () => {
    const source = [
      "import { something } from './nearby'",
      '',
      ['function', 'taskRecord(overrides: Partial<TaskRecord> = {}): TaskRecord {'].join(' '),
      '  return {',
      "    id: 'task_one',",
      "    name: 'Task',",
      '    ...overrides,',
      '  }',
      '}',
      '',
      "const row = taskRecord({ name: 'Ship' })",
      'const bare = taskRecord()',
      '',
    ].join('\n')
    const next = rewriteFixtureSource('src/app/example.test.ts', source)
    expect(next).toContain("import { something } from './nearby'")
    expect(next).toContain("import { taskRecord } from '../test/recordFixtures'")
    expect(next).not.toContain(['function', 'taskRecord'].join(' '))
    expect(next).toContain("const row = taskRecord({ id: 'task_one', name: 'Ship' })")
    expect(next).toContain("const bare = taskRecord({ id: 'task_one', name: 'Task' })")
  })

  it('points the old fixture modules at the shared module', () => {
    const source = "import { taskRecordFixture } from '../test/readModelRecordFixtures'\n"
    expect(rewriteFixtureSource('src/app/example.test.ts', source)).toBe(
      "import { taskRecordFixture } from '../test/recordFixtures'\n",
    )
  })

  it('replaces a copied deferred() with the shared import', () => {
    const source = [
      "import { useLatestAsync } from './useLatestAsync'",
      '',
      ['function', 'deferred<T>() {'].join(' '),
      '  let resolve!: (value: T) => void',
      '  const promise = new Promise<T>((done) => { resolve = done })',
      '  return { promise, resolve }',
      '}',
      '',
      'const first = deferred<string>()',
      '',
    ].join('\n')
    const next = rewriteFixtureSource('src/app/useLatestAsync.test.ts', source)
    expect(next).not.toContain(['function', 'deferred'].join(' '))
    expect(next).toContain('const first = deferred<string>()')
    expect(next).toContain("import { deferred } from '../test/recordFixtures'")
  })
})
