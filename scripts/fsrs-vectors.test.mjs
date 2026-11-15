import { describe, expect, it } from 'vitest'
import { generateVectors, generatorArgs } from './fsrs-vectors.mjs'

describe('fsrs-vectors (D12: py-fsrs reference vectors)', () => {
  it('runs the locked uv project, offline only when checking', () => {
    expect(generatorArgs({ offline: true })).toEqual(['run', '--project', 'python/fsrs-reference', '--frozen', '--offline', 'python', 'python/fsrs-reference/generate.py'])
    expect(generatorArgs({ offline: false })).not.toContain('--offline')
  })

  it('names the fix when uv is missing or the generator fails', () => {
    const missing = () => ({ error: Object.assign(new Error('spawn uv ENOENT'), { code: 'ENOENT' }), status: null })
    expect(() => generateVectors({ offline: true, spawn: missing })).toThrow('uv is not installed')
    const failed = () => ({ status: 2, stdout: '', stderr: 'no fsrs in cache' })
    expect(() => generateVectors({ offline: true, spawn: failed })).toThrow(/Run `npm run fsrs:vectors` once[\s\S]*no fsrs in cache/)
    expect(generateVectors({ offline: true, spawn: () => ({ status: 0, stdout: '{}\n' }) })).toBe('{}\n')
  })
})
