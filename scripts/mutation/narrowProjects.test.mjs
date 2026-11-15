import { describe, expect, it } from 'vitest'
import { narrowProjects } from './narrowProjects.mjs'

const projects = [
  { extends: true, test: { name: 'node', environment: 'node', include: ['src/domain/**/*.test.ts'], exclude: ['src/domain/dom.test.ts'] } },
  { extends: true, test: { name: 'ui', environment: 'happy-dom', exclude: ['src/domain/**'] } },
  { extends: true, test: { name: 'dom', environment: 'happy-dom', include: ['src/domain/dom.test.ts'] } },
]

describe('narrowProjects', () => {
  it('keeps each test file in the project that runs it, with that project\'s environment', () => {
    const result = narrowProjects(projects, ['src/domain/a.test.ts', 'src/domain/dom.test.ts', 'src/app/b.test.ts'])
    expect(result.map((p) => [p.test.name, p.test.environment, p.test.include])).toEqual([
      ['node', 'node', ['src/domain/a.test.ts']],
      ['ui', 'happy-dom', ['src/app/b.test.ts']],
      ['dom', 'happy-dom', ['src/domain/dom.test.ts']],
    ])
  })

  it('drops a project with none of the module\'s tests', () => {
    expect(narrowProjects(projects, ['src/domain/a.test.ts']).map((p) => p.test.name)).toEqual(['node'])
  })

  it('applies the root exclude to a project without its own', () => {
    expect(narrowProjects([{ test: { name: 'x' } }], ['a/x.test.ts', 'b/y.test.ts'], ['a/**']).map((p) => p.test.include)).toEqual([['b/y.test.ts']])
  })
})
