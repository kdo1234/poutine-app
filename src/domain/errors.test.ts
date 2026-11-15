import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { abortError, asError, followAbort, isAbortError, linkSignals, withTimeout } from './errors'

describe('asError (CH13)', () => {
  it.each([
    { name: 'an Error as it is', value: new TypeError('bad input'), message: 'bad input' },
    { name: 'a string as its message', value: 'disk full', message: 'disk full' },
    { name: 'an object without "[object Object]"', value: { code: 7 }, message: 'An unknown failure.' },
  ])('gives $name', ({ value, message }) => {
    const error = asError(value)
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe(message)
    if (!(value instanceof Error)) expect(error.cause).toBe(value)
    else expect(error).toBe(value)
  })
})

describe('abort signals', () => {
  it('links signals and applies a time limit', async () => {
    const caller = new AbortController()
    const other = new AbortController()
    const linked = linkSignals(caller.signal, other.signal)
    expect(linked.aborted).toBe(false)
    other.abort()
    expect(linked.aborted).toBe(true)
    expect(caller.signal.aborted).toBe(false)

    const limited = withTimeout(caller.signal, 10_000)
    expect(limited.aborted).toBe(false)
    caller.abort()
    expect(limited.aborted).toBe(true)

    const timed = withTimeout(undefined, 20)
    await new Promise<void>((resolve) => timed.addEventListener('abort', () => resolve(), { once: true }))
    expect(timed.aborted).toBe(true)
    expect(isAbortError(abortError())).toBe(true)
  })

  it('drops the listener when the work stops, including 100 follows of one signal', () => {
    const controller = new AbortController()
    const before = getEventListeners(controller.signal, 'abort').length
    let runs = 0
    const followed = followAbort(controller.signal, () => { runs += 1 })
    expect(getEventListeners(controller.signal, 'abort').length).toBe(before + 1)
    followed.stop()
    controller.abort()
    expect(runs).toBe(0)
    expect(getEventListeners(controller.signal, 'abort').length).toBe(before)

    const again = new AbortController()
    const started = getEventListeners(again.signal, 'abort').length
    for (let step = 0; step < 100; step += 1) followAbort(again.signal, () => undefined).stop()
    expect(getEventListeners(again.signal, 'abort').length).toBe(started)

    let immediate = 0
    const aborted = followAbort(AbortSignal.abort(), () => { immediate += 1 })
    aborted.stop()
    expect(immediate).toBe(1)
    expect(getEventListeners(AbortSignal.abort(), 'abort').length).toBe(0)
  })
})
