import { renderHook, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentSystemTheme, useTheme } from './useTheme'

function installMatchMedia(matches: boolean) {
  let listener: EventListenerOrEventListenerObject | undefined
  const query = {
    matches,
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn((_type: string, nextListener: EventListenerOrEventListenerObject) => {
      listener = nextListener
    }),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  } satisfies MediaQueryList
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => query),
  })
  return {
    query,
    change(matches: boolean) {
      query.matches = matches
      const event = { matches } as MediaQueryListEvent
      if (typeof listener === 'function') listener(event)
      else listener?.handleEvent(event)
    },
  }
}

describe('useTheme', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('initializes system appearance from matchMedia without a dark-first flip', () => {
    installMatchMedia(false)

    const { result } = renderHook(() => useTheme())

    expect(result.current.theme).toBe('system')
    expect(result.current.resolvedTheme).toBe('light')
  })

  it('initializes dark when system appearance is dark', () => {
    installMatchMedia(true)

    expect(currentSystemTheme()).toBe('dark')
    const { result } = renderHook(() => useTheme())

    expect(result.current.resolvedTheme).toBe('dark')
    // SM4: the :root tokens read the theme from <html>.
    expect(document.documentElement.dataset.theme).toBe('dark')
    act(() => { result.current.setTheme('light') })
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('follows system appearance changes only while preference is system', () => {
    const system = installMatchMedia(false)
    const { result } = renderHook(() => useTheme())

    expect(result.current.resolvedTheme).toBe('light')

    act(() => system.change(true))
    expect(result.current.resolvedTheme).toBe('dark')

    act(() => result.current.setTheme('light'))
    expect(result.current.resolvedTheme).toBe('light')

    act(() => system.change(false))
    expect(result.current.resolvedTheme).toBe('light')
  })
})
