import { describe, expect, it } from 'vitest'
import { buildSideBySideDiff, buildUnifiedTextDiff } from './textDiff'

describe('buildUnifiedTextDiff', () => {
  it('marks added and removed lines', () => {
    expect(buildUnifiedTextDiff('title = "Old"\nbody = "same"', 'title = "New"\nbody = "same"')).toBe([
      '- title = "Old"',
      '+ title = "New"',
      '  body = "same"',
    ].join('\n'))
  })

  it('reports no changes for identical text', () => {
    expect(buildUnifiedTextDiff('same', 'same')).toBe('No changes.')
  })
})

describe('buildSideBySideDiff', () => {
  it('pairs a run of removed lines with the added lines after it and keeps unchanged lines on both sides', () => {
    expect(buildSideBySideDiff('a\nold 1\nold 2\nz', 'a\nnew 1\nz\nextra')).toEqual([
      { kind: 'same', left: 'a', right: 'a' },
      { kind: 'change', left: 'old 1', right: 'new 1' },
      { kind: 'change', left: 'old 2', right: undefined },
      { kind: 'same', left: 'z', right: 'z' },
      { kind: 'change', left: undefined, right: 'extra' },
    ])
  })

  it('has no change rows for equal texts', () => {
    expect(buildSideBySideDiff('x\ny', 'x\ny').every((row) => row.kind === 'same')).toBe(true)
  })
})
