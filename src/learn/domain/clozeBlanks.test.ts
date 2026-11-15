// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { normalizeClozeBlanks } from './clozeBlanks.ts'

describe('normalizeClozeBlanks', () => {
  it('leaves text without a blank untouched', () => {
    expect(normalizeClozeBlanks('softmax sums to 1')).toBe('softmax sums to 1')
  })

  it('wraps a prose blank in math delimiters', () => {
    expect(normalizeClozeBlanks('h\'(x) = ▢')).toBe('h\'(x) = $\\square$')
  })

  it('keeps a blank inside inline math as a bare \\square', () => {
    expect(normalizeClozeBlanks('$\\theta_t = \\theta_{t-1} - ▢$')).toBe('$\\theta_t = \\theta_{t-1} - \\square$')
  })

  it('handles display math and several blanks in one string', () => {
    expect(normalizeClozeBlanks('$$a = ▢$$ and then ▢')).toBe('$$a = \\square$$ and then $\\square$')
  })

  it('does not disturb dollar amounts outside math', () => {
    expect(normalizeClozeBlanks('costs $5 and ▢')).toBe('costs $5 and $\\square$')
  })
})
