// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseConceptNotebook, serializeConceptNotebook } from './conceptNotebook'

describe('parseConceptNotebook', () => {
  it('returns empty for blank input', () => {
    expect(parseConceptNotebook('')).toEqual({ exerciseCode: {}, freeCells: [] })
    expect(parseConceptNotebook('   \n ')).toEqual({ exerciseCode: {}, freeCells: [] })
  })

  it('separates exercise cells (by fence info string) from free cells', () => {
    const md = [
      '```python exercise="stable-softmax"',
      'def softmax(z):',
      '    return z',
      '```',
      '',
      '```python',
      'x = 1',
      '```',
    ].join('\n')
    expect(parseConceptNotebook(md)).toEqual({
      exerciseCode: { 'stable-softmax': 'def softmax(z):\n    return z' },
      freeCells: ['x = 1'],
    })
  })

  it('treats a malformed exercise id as a free cell instead of dropping it', () => {
    const md = ['```python exercise="Not Valid!"', 'x = 1', '```'].join('\n')
    expect(parseConceptNotebook(md)).toEqual({ exerciseCode: {}, freeCells: ['x = 1'] })
  })
})

describe('serializeConceptNotebook', () => {
  it('round-trips through parseConceptNotebook', () => {
    const doc = { exerciseCode: { a: 'code-a', b: 'code-b' }, freeCells: ['free-1', 'free-2'] }
    const md = serializeConceptNotebook(doc, ['a', 'b'])
    expect(parseConceptNotebook(md)).toEqual(doc)
  })

  it('skips exercise ids with no entry in exerciseCode', () => {
    const md = serializeConceptNotebook({ exerciseCode: { a: 'code-a' }, freeCells: [] }, ['a', 'b'])
    expect(md).toBe('```python exercise="a"\ncode-a\n```\n')
  })

  it('orders exercise cells before free cells', () => {
    const md = serializeConceptNotebook({ exerciseCode: { a: 'code-a' }, freeCells: ['free'] }, ['a'])
    expect(md).toBe('```python exercise="a"\ncode-a\n```\n\n```python\nfree\n```\n')
  })

  it('returns an empty string for an empty document', () => {
    expect(serializeConceptNotebook({ exerciseCode: {}, freeCells: [] }, [])).toBe('')
  })
})
