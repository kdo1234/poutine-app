import { describe, expect, it } from 'vitest'
import { secretsMatch } from './secretCompare'

describe('secretsMatch (CH3)', () => {
  it.each([
    ['tok_abc', 'tok_abc', true],
    ['tok_abd', 'tok_abc', false],
    ['tok_ab', 'tok_abc', false],
    ['', 'tok_abc', false],
    ['', '', false],
  ])('%s against %s is %s', (presented, expected, match) => {
    expect(secretsMatch(presented, expected)).toBe(match)
  })
})
