import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { touchEvent } from '../test/touchEvents'
import { useIOSSwipeGestures } from './useIOSSwipeGestures'

function GestureHarness({
  enabled = true,
  onBack = vi.fn(),
  onForward = vi.fn(),
  onPreview = vi.fn(),
}: {
  enabled?: boolean
  onBack?: () => void
  onForward?: () => void
  onPreview?: (preview: { direction: 'back' | 'forward'; offset: number } | null) => void
}) {
  useIOSSwipeGestures({ enabled, onBack, onForward, onPreview })
  return <input aria-label="Text input" />
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

describe('useIOSSwipeGestures', () => {
  beforeEach(() => {
    setViewport(390, 844)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not handle upward swipes from the bottom edge', () => {
    const onBack = vi.fn()
    const onForward = vi.fn()
    render(<GestureHarness onBack={onBack} onForward={onForward} />)

    window.dispatchEvent(touchEvent('touchstart', { clientX: 200, clientY: 836 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 204, clientY: 730 }))

    expect(onBack).not.toHaveBeenCalled()
    expect(onForward).not.toHaveBeenCalled()
  })

  it('navigates back and forward for horizontal edge swipes', () => {
    const onBack = vi.fn()
    const onForward = vi.fn()
    render(<GestureHarness onBack={onBack} onForward={onForward} />)

    window.dispatchEvent(touchEvent('touchstart', { clientX: 8, clientY: 300 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 86, clientY: 308 }))
    expect(onBack).not.toHaveBeenCalled()
    window.dispatchEvent(touchEvent('touchend', { clientX: 86, clientY: 308 }))

    window.dispatchEvent(touchEvent('touchstart', { clientX: 384, clientY: 300 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 304, clientY: 302 }))
    window.dispatchEvent(touchEvent('touchend', { clientX: 304, clientY: 302 }))

    expect(onBack).toHaveBeenCalledOnce()
    expect(onForward).toHaveBeenCalledOnce()
  })

  it('reports swipe preview before navigation threshold', () => {
    const onBack = vi.fn()
    const onPreview = vi.fn()
    render(<GestureHarness onBack={onBack} onPreview={onPreview} />)

    window.dispatchEvent(touchEvent('touchstart', { clientX: 8, clientY: 300 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 34, clientY: 304 }))

    expect(onPreview).toHaveBeenLastCalledWith({ direction: 'back', offset: 26 })
    expect(onBack).not.toHaveBeenCalled()
  })

  it('commits an edge swipe if iOS cancels the touch after the threshold', () => {
    const onBack = vi.fn()
    render(<GestureHarness onBack={onBack} />)

    window.dispatchEvent(touchEvent('touchstart', { clientX: 8, clientY: 300 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 86, clientY: 308 }))
    window.dispatchEvent(touchEvent('touchcancel', { clientX: 86, clientY: 308 }))

    expect(onBack).toHaveBeenCalledOnce()
  })

  it('commits navigation before clearing the swipe preview', () => {
    const events: string[] = []
    render(
      <GestureHarness
        onBack={() => events.push('back')}
        onPreview={(preview) => events.push(preview ? `preview:${preview.direction}` : 'preview:null')}
      />,
    )

    window.dispatchEvent(touchEvent('touchstart', { clientX: 8, clientY: 300 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 86, clientY: 308 }))
    window.dispatchEvent(touchEvent('touchend', { clientX: 86, clientY: 308 }))

    expect(events).toEqual(['preview:null', 'preview:back', 'back', 'preview:null'])
  })

  it('ignores swipes that begin inside text entry controls', () => {
    const onBack = vi.fn()
    const view = render(<GestureHarness onBack={onBack} />)
    const input = view.getByRole('textbox', { name: 'Text input' })

    input.dispatchEvent(touchEvent('touchstart', { clientX: 8, clientY: 300 }))
    window.dispatchEvent(touchEvent('touchmove', { clientX: 90, clientY: 300 }))

    expect(onBack).not.toHaveBeenCalled()
  })
})
