// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  boundKernelErrorFields,
  boundKernelTestError,
  claimKernelOutput,
  kernelDisplayDecision,
  learnKernelMaxStdoutBytes,
  truncateUtf8ToBytes,
  type KernelOutputBudget,
} from './kernelLimits'

function budget(bytes = 0): KernelOutputBudget {
  return { bytes, capped: false }
}

describe('claimKernelOutput', () => {
  it('keeps a payload that fits and counts its UTF-8 bytes', () => {
    const state = budget()
    expect(claimKernelOutput(state, 'é!', 4)).toEqual({ text: 'é!', overflow: false })
    expect(state).toEqual({ bytes: 3, capped: false })
  })

  it('truncates the crossing payload to the remaining bytes and then rejects more', () => {
    const state = budget(2)
    expect(claimKernelOutput(state, 'abcdef', 6)).toEqual({ text: 'abcd', overflow: true })
    expect(state).toEqual({ bytes: 6, capped: true })
    expect(claimKernelOutput(state, 'more', 6)).toEqual({ text: '', overflow: true })
    expect(state.bytes).toBe(6)
  })

  it('does not split a code point that would cross the remaining bytes', () => {
    const state = budget()
    expect(truncateUtf8ToBytes('éé', 3)).toBe('é')
    expect(claimKernelOutput(state, 'éé', 3)).toEqual({ text: 'é', overflow: true })
    expect(claimKernelOutput(budget(), '🙂', 3)).toEqual({ text: '', overflow: true })
  })

  it('counts an error value and traceback lines in order, and a later line does not fit', () => {
    const state = budget()
    expect(claimKernelOutput(state, 'err', 7)).toEqual({ text: 'err', overflow: false })
    expect(claimKernelOutput(state, 'abcd', 7)).toEqual({ text: 'abcd', overflow: false })
    expect(claimKernelOutput(state, 'ZZ', 7)).toEqual({ text: '', overflow: true })
  })

  it('treats one byte past the real stdout cap as overflow without posting it', () => {
    const state = budget(learnKernelMaxStdoutBytes)
    expect(learnKernelMaxStdoutBytes).toBe(64 * 1024 * 1024)
    const claimed = claimKernelOutput(state, 'x')
    expect(claimed).toEqual({ text: '', overflow: true })
    expect(state.capped).toBe(true)
  })

  it('accepts a payload that fills the remaining budget exactly', () => {
    const state = budget(learnKernelMaxStdoutBytes - 2)
    expect(claimKernelOutput(state, 'ok')).toEqual({ text: 'ok', overflow: false })
    expect(state).toEqual({ bytes: learnKernelMaxStdoutBytes, capped: false })
  })
})

describe('bound kernel errors', () => {
  it('counts the name before the message, and a name that crosses the real cap is truncated', () => {
    const state = budget(learnKernelMaxStdoutBytes - 4)
    const bounded = boundKernelErrorFields(state, {
      ename: 'ABCDEFGH',
      evalue: '',
      traceback: ['traceback-line'],
    })
    expect(bounded).toEqual({ ename: 'ABCD', evalue: '', traceback: [] })
    expect(state).toEqual({ bytes: learnKernelMaxStdoutBytes, capped: true })
  })

  it('keeps an empty message when the name fits, and the next field that does not fit is truncated', () => {
    const state = budget()
    const bounded = boundKernelErrorFields(state, {
      ename: 'ABCD',
      evalue: '',
      traceback: ['EFGHIJ'],
    }, 6)
    expect(bounded).toEqual({ ename: 'ABCD', evalue: '', traceback: ['EF'] })
    expect(state.capped).toBe(true)
    expect(state.bytes).toBe(6)
  })

  it('skips the error when the budget is already capped', () => {
    const state = budget(12)
    state.capped = true
    expect(boundKernelErrorFields(state, { ename: 'ValueError', evalue: 'nope', traceback: ['line'] })).toBeUndefined()
    expect(state).toEqual({ bytes: 12, capped: true })
  })

  it('skips the error when the name, message, and traceback all miss the remaining room', () => {
    const state = budget(learnKernelMaxStdoutBytes)
    expect(boundKernelErrorFields(state, { ename: 'E', evalue: 'v', traceback: ['t'] })).toBeUndefined()
    expect(state.capped).toBe(true)
  })

  it('copies only the bounded test fields and counts the name before the message', () => {
    const raw = {
      ename: 'A'.repeat(20),
      evalue: 'nope',
      traceback: ['line'],
      stage: 'test' as const,
      leak: 'secret',
    }
    const bounded = boundKernelTestError(budget(), raw, 10)
    expect(bounded).toEqual({ ename: 'A'.repeat(10), evalue: '', traceback: [], stage: 'test' })
    expect(bounded && 'leak' in bounded).toBe(false)
  })
})

describe('kernelDisplayDecision', () => {
  it('posts a display that fits and counts the serialized bytes', () => {
    const state = budget()
    const viz = { primitive: 'line', params: { series: [] } }
    expect(kernelDisplayDecision(state, viz)).toBe('post')
    expect(state).toEqual({
      bytes: new TextEncoder().encode(JSON.stringify(viz)).byteLength,
      capped: false,
    })
  })

  it('posts a display that fills the remaining budget exactly', () => {
    const viz = { ok: true }
    const size = new TextEncoder().encode(JSON.stringify(viz)).byteLength
    const state = budget(learnKernelMaxStdoutBytes - size)
    expect(kernelDisplayDecision(state, viz)).toBe('post')
    expect(state).toEqual({ bytes: learnKernelMaxStdoutBytes, capped: false })
  })

  it('drops a display that crosses the cap and refuses the next one', () => {
    const state = budget(learnKernelMaxStdoutBytes - 8)
    expect(kernelDisplayDecision(state, { primitive: 'line', note: 'x'.repeat(20) })).toBe('exhausted')
    expect(state.capped).toBe(true)
    expect(state.bytes).toBe(learnKernelMaxStdoutBytes)
    expect(kernelDisplayDecision(state, { ok: true })).toBe('exhausted')
  })

  it('drops a display that cannot be serialized and leaves the budget open', () => {
    const state = budget(3)
    expect(kernelDisplayDecision(state, 1n)).toBe('drop')
    expect(state).toEqual({ bytes: 3, capped: false })
  })
})
