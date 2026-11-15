import { describe, expect, it } from 'vitest'
import { OUTPUT_CAP, fairShares, parseRefsArgs, renderSections } from './refs-sections.mjs'

describe('fairShares', () => {
  it.each([
    [[100, 100], 1000, [100, 100]],
    [[100, 5000, 5000], 6000, [100, 2950, 2950]],
    [[9000, 9000], 6000, [3000, 3000]],
    [[0, 9000], 6000, [0, 6000]],
  ])('needs %j under %i get %j', (needs, total, shares) => {
    expect(fairShares(needs, total)).toEqual(shares)
  })
})

describe('parseRefsArgs', () => {
  it('separates value flags, boolean flags and names, and reports a value flag with no value', () => {
    expect(parseRefsArgs(['A', '--in', 'f.ts', 'B', '--no-tests'], { valueFlags: ['--in'], boolFlags: ['--no-tests'] }))
      .toEqual({ values: { '--in': 'f.ts' }, bools: { '--no-tests': true }, names: ['A', 'B'], missing: [] })
    expect(parseRefsArgs(['--find'], { valueFlags: ['--find'] }).missing).toEqual(['--find'])
  })
})

describe('renderSections', () => {
  const long = (n) => Array.from({ length: n }, (_, i) => `line ${i} ${'x'.repeat(40)}`)
  it('prints a single section without a header, under the whole cap', () => {
    const r = renderSections([{ title: 'A', code: 0, lines: long(500) }], '--x')
    expect(r.text.startsWith('line 0')).toBe(true)
    expect(r.text.length).toBeLessThanOrEqual(OUTPUT_CAP + 60) // the cut note itself may run past the cap
    expect(r.text.endsWith('… (output capped at ~6 KB: narrow with --x)')).toBe(true)
  })

  it('gives every section a header, keeps the small ones whole and returns the highest code', () => {
    const r = renderSections([{ title: 'A', code: 0, lines: long(500) }, { title: 'B', code: 1, lines: ['missing B'] }], '--x')
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/^== A\n/)
    expect(r.text).toContain('… (A: cut at its ~')
    expect(r.text.endsWith('== B\nmissing B')).toBe(true)
  })
})
