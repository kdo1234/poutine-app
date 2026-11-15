import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeRoutineWake } from './routineWake'

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
})

describe('subscribeRoutineWake — catch-up on wake/foreground', () => {
  it('fires on system resume (desktop power event) but not on suspend', () => {
    let emit: (event: { type: 'suspend' | 'resume'; at: string }) => void = () => undefined
    const unsubscribePower = vi.fn()
    Object.defineProperty(window, 'poutine', { configurable: true, value: { onPowerEvent: (callback: typeof emit) => { emit = callback; return unsubscribePower } } })
    const onWake = vi.fn()

    const unsubscribe = subscribeRoutineWake(onWake)
    emit({ type: 'suspend', at: '' })
    expect(onWake).not.toHaveBeenCalled()
    emit({ type: 'resume', at: '' })
    expect(onWake).toHaveBeenCalledTimes(1)
    unsubscribe()
    expect(unsubscribePower).toHaveBeenCalled()
  })

  it('fires when the app returns to the foreground (mobile), and stops after unsubscribe', () => {
    const onWake = vi.fn()
    const unsubscribe = subscribeRoutineWake(onWake)
    const visibility = vi.spyOn(document, 'visibilityState', 'get')

    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(onWake).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(onWake).toHaveBeenCalledTimes(1)

    unsubscribe()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(onWake).toHaveBeenCalledTimes(1)
    visibility.mockRestore()
  })
})
