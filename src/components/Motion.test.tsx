import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HeightCollapse } from './Motion'
import { motionExitDurationMs, scrollBehavior, useMotionPresence } from './motionHooks'

function PresenceHarness({ open }: { open: boolean }) {
  const presence = useMotionPresence(open)
  return presence.render ? <div data-testid="presence" data-state={presence.state}>Menu</div> : null
}

describe('motion primitives', () => {
  it('keeps content mounted during exit before unmounting', () => {
    vi.useFakeTimers()
    const { rerender } = render(<PresenceHarness open />)

    expect(screen.getByTestId('presence')).toHaveAttribute('data-state', 'entered')

    rerender(<PresenceHarness open={false} />)
    expect(screen.getByTestId('presence')).toHaveAttribute('data-state', 'exiting')

    act(() => {
      vi.advanceTimersByTime(motionExitDurationMs)
    })
    expect(screen.queryByTestId('presence')).toBeNull()
    vi.useRealTimers()
  })

  it('marks collapsing content aria-hidden while it exits', () => {
    vi.useFakeTimers()
    const { rerender } = render(
      <HeightCollapse open aria-label="Details">
        <p>Expanded content</p>
      </HeightCollapse>,
    )

    expect(screen.getByLabelText('Details')).toHaveAttribute('data-motion-state', 'entered')
    expect(screen.getByText('Expanded content')).toBeInTheDocument()

    rerender(
      <HeightCollapse open={false} aria-label="Details">
        <p>Expanded content</p>
      </HeightCollapse>,
    )
    expect(screen.getByLabelText('Details')).toHaveAttribute('data-motion-state', 'exiting')
    expect(screen.getByLabelText('Details')).toHaveAttribute('aria-hidden', 'true')

    act(() => {
      vi.advanceTimersByTime(motionExitDurationMs)
    })
    expect(screen.queryByText('Expanded content')).toBeNull()
    vi.useRealTimers()
  })
})

describe('scrollBehavior (A11-12)', () => {
  it.each([[true, 'auto'], [false, 'smooth']] as const)('Reduce Motion %s scrolls with %s', (reduce, behavior) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query === '(prefers-reduced-motion: reduce)' }))
    try {
      expect(scrollBehavior()).toBe(behavior)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
