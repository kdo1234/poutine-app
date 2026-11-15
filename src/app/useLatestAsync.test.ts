import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { abortError } from '../domain/errors'
import { useLatestAsync } from './useLatestAsync'
import { deferred } from '../test/recordFixtures'
import { at } from '../test/at';



describe('useLatestAsync (SE7)', () => {
  it('applies only the latest load, turns a rejection into unavailable, and Retry loads again', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    // Each load is made only when it is called, so the rejection is never left unhandled.
    const loads = [() => first.promise, () => second.promise, () => Promise.reject(new Error('down')), () => Promise.resolve('back')]
    let calls = 0
    const { result, rerender } = renderHook(({ id }) => useLatestAsync(() => at(loads, calls++)(), [id]), { initialProps: { id: 1 } })
    expect(result.current.state).toEqual({ phase: 'loading' })
    rerender({ id: 2 })
    await act(async () => { first.resolve('stale'); second.resolve('fresh') })
    expect(result.current.state).toEqual({ phase: 'ready', value: 'fresh' })
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.state).toEqual({ phase: 'unavailable', reason: 'down' }))
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.state).toEqual({ phase: 'ready', value: 'back' }))
  })

  it('handles the rejection of a load it already superseded: it never escapes and never applies', async () => {
    let rejectStale!: (error: Error) => void
    const stale = new Promise<string>((_resolve, reject) => { rejectStale = reject })
    const loads = [() => stale, () => Promise.resolve('fresh')]
    let calls = 0
    const { result, rerender } = renderHook(({ id }) => useLatestAsync(() => at(loads, calls++)(), [id]), { initialProps: { id: 1 } })
    rerender({ id: 2 })
    await waitFor(() => expect(result.current.state).toEqual({ phase: 'ready', value: 'fresh' }))
    await act(async () => { rejectStale(new Error('late failure')) })
    expect(result.current.state).toEqual({ phase: 'ready', value: 'fresh' })
  })

  it('a value set from an event wins over a load still running; no loader stays loading', async () => {
    const slow = deferred<string>()
    const { result } = renderHook(() => useLatestAsync(() => slow.promise, []))
    act(() => result.current.set('event'))
    await act(async () => { slow.resolve('late') })
    expect(result.current.state).toEqual({ phase: 'ready', value: 'event' })
    expect(renderHook(() => useLatestAsync<string>(null, [])).result.current.state).toEqual({ phase: 'loading' })
  })

  it('drops an answer that arrives after the load is gone', async () => {
    const slow = deferred<string>()
    const { result, rerender } = renderHook(
      ({ load }: { load: (() => Promise<string>) | null }) => useLatestAsync(load, [load]),
      { initialProps: { load: (() => slow.promise) as (() => Promise<string>) | null } },
    )
    rerender({ load: null })
    await act(async () => { slow.resolve('late') })
    expect(result.current.state).toEqual({ phase: 'loading' })
  })

  it('keeps the last ready value while the next load runs, and an abort is not a failure', async () => {
    const second = deferred<string>()
    const loads = [() => Promise.resolve('first'), () => second.promise]
    let calls = 0
    const { result, rerender } = renderHook(
      ({ id }) => useLatestAsync(() => loads[calls++]!(), [id], { keepPrevious: true }),
      { initialProps: { id: 1 } },
    )
    await waitFor(() => expect(result.current.state).toEqual({ phase: 'ready', value: 'first' }))
    rerender({ id: 2 })
    expect(result.current.state).toEqual({ phase: 'ready', value: 'first' })
    await act(async () => { second.resolve('second') })
    expect(result.current.state).toEqual({ phase: 'ready', value: 'second' })

    const aborted = renderHook(() => useLatestAsync(() => Promise.reject(abortError()), []))
    await act(async () => { await Promise.resolve() })
    expect(aborted.result.current.state).toEqual({ phase: 'loading' })
  })

  it('starts one load for a burst of dependency changes', async () => {
    let calls = 0
    const { result, rerender } = renderHook(
      ({ id }) => useLatestAsync(() => { calls += 1; return Promise.resolve(id) }, [id], { debounceMs: 40 }),
      { initialProps: { id: 'a' } },
    )
    rerender({ id: 'b' })
    expect(calls).toBe(0)
    await waitFor(() => expect(result.current.state).toEqual({ phase: 'ready', value: 'b' }))
    expect(calls).toBe(1)
  })
})
