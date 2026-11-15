import { expect, it } from 'vitest'
import { dispatchTypedEvent } from './dispatchTypedEvent'

it('delivers a typed window event to its listener', () => {
  const heard: number[] = []
  const type = 'poutine:typed-dispatch-probe'
  const onEvent = (event: Event) => {
    heard.push((event as CustomEvent<number>).detail)
  }
  window.addEventListener(type, onEvent)
  try {
    expect(dispatchTypedEvent(type, window, { detail: 4 })).toBe(true)
    expect(heard).toEqual([4])
  } finally {
    window.removeEventListener(type, onEvent)
  }
})
