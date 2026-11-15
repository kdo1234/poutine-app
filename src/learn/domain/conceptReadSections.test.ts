// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { keepLineBreaks, splitHowItWorks, splitPictureItAt, stripHiddenCheckBlocks, workedExampleSteps } from './conceptReadSections.ts'

describe('splitPictureItAt', () => {
  it('splits the analogy from the trailing "Breaks down where" aside', () => {
    const result = splitPictureItAt('An everyday analogy. Breaks down where: it does not scale to large numbers.')
    expect(result.analogy).toBe('An everyday analogy.')
    expect(result.breaksDownWhere).toBe('Breaks down where: it does not scale to large numbers.')
  })

  it('returns the whole text as the analogy when there is no marker', () => {
    const result = splitPictureItAt('Just an analogy with no aside.')
    expect(result.analogy).toBe('Just an analogy with no aside.')
    expect(result.breaksDownWhere).toBe('')
  })
})

describe('splitHowItWorks', () => {
  it('splits the formula/prose from the "In words" gloss', () => {
    const result = splitHowItWorks('$$p_i = e^{z_i}/\\sum e^{z_j}$$\n\nIn words: exponentiate then normalize.')
    expect(result.formula).toBe('$$p_i = e^{z_i}/\\sum e^{z_j}$$')
    expect(result.inWords).toBe('In words: exponentiate then normalize.')
  })

  it('returns the whole text as the formula when there is no "In words" paragraph', () => {
    const result = splitHowItWorks('Six lines of reference code, no formula.')
    expect(result.formula).toBe('Six lines of reference code, no formula.')
    expect(result.inWords).toBe('')
  })
})

describe('stripHiddenCheckBlocks', () => {
  it('removes a fenced "python check" block', () => {
    const text = 'z = [2, 1, 0]\n\n```python check\nassert True\n```'
    expect(stripHiddenCheckBlocks(text)).toBe('z = [2, 1, 0]')
  })

  it('leaves ordinary python code blocks alone', () => {
    const text = 'See:\n\n```python\nprint(1)\n```'
    expect(stripHiddenCheckBlocks(text)).toBe(text)
  })

  it('returns an empty string unchanged', () => {
    expect(stripHiddenCheckBlocks('')).toBe('')
  })
})

describe('keepLineBreaks', () => {
  it('keeps each worked-example line on its own line', () => {
    expect(keepLineBreaks('a = 1\nb = 2\nc = 3')).toBe('a = 1  \nb = 2  \nc = 3')
  })

  it('leaves lists, code fences and blank-line paragraphs alone', () => {
    const text = 'Intro\n- one\n- two\n\n```python\nx = 1\ny = 2\n```\nAfter'
    expect(keepLineBreaks(text)).toBe(text)
  })
})

describe('workedExampleSteps', () => {
  it('makes one step per line, skipping blank lines', () => {
    expect(workedExampleSteps('a = 1\n\nb = 2\nc = 3')).toEqual(['a = 1', 'b = 2', 'c = 3'])
  })

  it('keeps a fenced code block whole and joins a heading to the next line', () => {
    expect(workedExampleSteps('### Setup\nx = 1\n```python\ny = 2\nz = 3\n```\nDone')).toEqual([
      '### Setup\n\nx = 1',
      '```python\ny = 2\nz = 3\n```',
      'Done',
    ])
  })
})

