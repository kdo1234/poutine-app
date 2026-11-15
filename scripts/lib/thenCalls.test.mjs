import { describe, expect, it } from 'vitest'
import { isThenScopeSource, thenOutsideLazyImportCount } from './thenCalls.mjs'

describe('then-outside-lazy-import', () => {
  it('counts a then that is not on a lazy import, an optional one too', () => {
    expect(thenOutsideLazyImportCount('load().then(use)', 'src/a.ts')).toBe(1)
    expect(thenOutsideLazyImportCount('api?.status?.().then(setStatus, report)', 'src/a.tsx')).toBe(1)
    expect(thenOutsideLazyImportCount('promise?.then(use)', 'electron/a.ts')).toBe(1)
    expect(thenOutsideLazyImportCount('load().catch(report).then(use).then(next)', 'src/a.ts')).toBe(2)
  })

  it('keeps the lazy import chain and what is not a then call', () => {
    expect(thenOutsideLazyImportCount("import('./m').then((m) => m.go())", 'src/a.ts')).toBe(0)
    expect(thenOutsideLazyImportCount("(import('./m')).catch(report).then((m) => m.go()).finally(done)", 'src/a.ts')).toBe(0)
    expect(thenOutsideLazyImportCount("typeof value.then === 'function'", 'src/a.ts')).toBe(0)
    expect(thenOutsideLazyImportCount('const thenable = { then(resolve) { resolve(1) } }', 'src/a.ts')).toBe(0)
  })

  it('reads production TypeScript under src and electron only', () => {
    expect(thenOutsideLazyImportCount('load().then(use)', 'src/a.test.ts')).toBe(0)
    expect(thenOutsideLazyImportCount('load().then(use)', 'scripts/a.mjs')).toBe(0)
    expect(isThenScopeSource('src/test/harness.ts')).toBe(false)
    expect(isThenScopeSource('electron/main.ts')).toBe(true)
  })
})
