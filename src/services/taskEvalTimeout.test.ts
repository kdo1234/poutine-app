import { describe, expect, it } from 'vitest'
import { defaultTaskEvalModelRequestTimeoutMs, resolveTaskEvalModelRequestTimeoutMs, taskEvalModelRequestTimeoutMs } from './aiCore'

describe('task eval request timeout', () => {
  it('keeps the product default of five minutes', () => {
    expect(defaultTaskEvalModelRequestTimeoutMs).toBe(300_000)
    expect(taskEvalModelRequestTimeoutMs).toBe(300_000)
  })

  it('accepts a positive override (eval harness on a loaded machine)', () => {
    expect(resolveTaskEvalModelRequestTimeoutMs('1200000')).toBe(1_200_000)
    expect(resolveTaskEvalModelRequestTimeoutMs(900_000)).toBe(900_000)
  })

  it('ignores missing, zero, negative and non-numeric overrides', () => {
    for (const bad of [undefined, '', '0', '-5', 'abc', NaN, Infinity]) {
      expect(resolveTaskEvalModelRequestTimeoutMs(bad)).toBe(300_000)
    }
  })
})
