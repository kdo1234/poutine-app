// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { formatSliderValue, parseCellSliders, setSliderValue } from './cellSliders'
import { at } from '../../test/at';

describe('parseCellSliders', () => {
  it('finds a float slider and picks a fine default step', () => {
    expect(parseCellSliders('temperature = 0.7  # @slider 0.1..2.0\nprint(temperature)')).toEqual([
      { name: 'temperature', line: 0, value: 0.7, min: 0.1, max: 2.0, step: 0.01, integer: false },
    ])
  })

  it('finds an integer slider with step 1 by default and honours an explicit step', () => {
    const [k, n] = parseCellSliders('k = 3  # @slider 1..10\nn = 4 # @slider 0..100 step 5')
    expect(k).toMatchObject({ name: 'k', line: 0, value: 3, min: 1, max: 10, step: 1, integer: true })
    expect(n).toMatchObject({ name: 'n', line: 1, value: 4, min: 0, max: 100, step: 5, integer: true })
  })

  it('finds several sliders in one cell, in order, including indented and negative ones', () => {
    const code = ['a = 1  # @slider 0..5', 'x = torch.ones(3)', '    b = -0.5  # @slider -1.0..1.0 step 0.25', 'c = 2'].join('\n')
    expect(parseCellSliders(code).map((s) => [s.name, s.line, s.value, s.min, s.max, s.step])).toEqual([
      ['a', 0, 1, 0, 5, 1],
      ['b', 2, -0.5, -1, 1, 0.25],
    ])
  })

  it('treats a float value in an integer range as a float slider', () => {
    expect(parseCellSliders('lr = 1.5  # @slider 0..3')[0]).toMatchObject({ integer: false, step: 0.1 })
  })

  it('ignores ordinary comments, malformed annotations and empty ranges', () => {
    expect(parseCellSliders('x = 1  # a slider would be nice')).toEqual([])
    expect(parseCellSliders('x = 1  # @slider 1..')).toEqual([])
    expect(parseCellSliders('x = y  # @slider 0..1')).toEqual([])
    expect(parseCellSliders('x = 1  # @slider 5..5')).toEqual([])
    expect(parseCellSliders('x = 1  # @slider 5..1')).toEqual([])
    expect(parseCellSliders('x == 1  # @slider 0..5')).toEqual([])
  })
})

describe('formatSliderValue', () => {
  it('keeps ints as ints and floats as floats (at least one decimal)', () => {
    expect(formatSliderValue({ integer: true, step: 1 }, 4.0000001)).toBe('4')
    expect(formatSliderValue({ integer: false, step: 0.01 }, 1)).toBe('1.0')
    expect(formatSliderValue({ integer: false, step: 0.01 }, 0.7000000001)).toBe('0.7')
    expect(formatSliderValue({ integer: false, step: 0.01 }, 1.23)).toBe('1.23')
    expect(formatSliderValue({ integer: false, step: 0.25 }, -0.75)).toBe('-0.75')
  })
})

describe('setSliderValue', () => {
  it('rewrites only the number, keeping spacing and the annotation', () => {
    const code = 'temperature   =   0.7  # @slider 0.1..2.0\nprint(temperature)'
    const slider = at(parseCellSliders(code), 0)
    expect(setSliderValue(code, slider, 1.25)).toBe('temperature   =   1.25  # @slider 0.1..2.0\nprint(temperature)')
  })

  it('updates the right line when a cell has several sliders, and round-trips through parse', () => {
    const code = 'a = 1  # @slider 0..5\nb = 0.5  # @slider 0.0..1.0'
    const b = at(parseCellSliders(code), 1)
    const next = setSliderValue(code, b, 0.9)
    expect(next).toBe('a = 1  # @slider 0..5\nb = 0.9  # @slider 0.0..1.0')
    expect(at(parseCellSliders(next), 1).value).toBe(0.9)
  })

  it('leaves the code alone when the line no longer carries the slider', () => {
    const slider = at(parseCellSliders('a = 1  # @slider 0..5'), 0)
    expect(setSliderValue('a = 1', slider, 3)).toBe('a = 1')
  })
})
