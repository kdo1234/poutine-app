import { describe, expect, it } from 'vitest'
import { deepEqual } from './deepEqual'

describe('deepEqual', () => {
  it.each([
    ['equal scalars', 1, 1, true],
    ['different scalars', 1, 2, false],
    ['NaN with NaN', Number.NaN, Number.NaN, true],
    ['null with undefined', null, undefined, false],
    ['key order is ignored', { a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }, true],
    ['array order matters', [1, 2], [2, 1], false],
    ['array length matters', [1], [1, 2], false],
    ['array with an object', [1], { 0: 1 }, false],
    ['an undefined key is absent', { a: 1, b: undefined }, { a: 1 }, true],
    ['a null key is present', { a: 1, b: null }, { a: 1 }, false],
    ['a nested difference', { a: { b: 1 } }, { a: { b: 2 } }, false],
    ['dates by time', new Date('2026-01-02T00:00:00Z'), new Date('2026-01-02T00:00:00Z'), true],
    ['a date with its text', new Date('2026-01-02T00:00:00Z'), '2026-01-02T00:00:00.000Z', false],
    ['two class instances', new Map(), new Map(), false],
    ['an object with null prototype', Object.assign(Object.create(null), { a: 1 }), { a: 1 }, true],
  ])('%s', (_name, left, right, expected) => {
    expect(deepEqual(left, right)).toBe(expected)
    expect(deepEqual(right, left)).toBe(expected)
  })
})
