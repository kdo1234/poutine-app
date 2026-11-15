import { resolve } from 'node:path'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { readCssWithImports } from '../styles/testCssImports'
import { NoticeCard } from './NoticeCard'

describe('NoticeCard', () => {
  it('uses a generic Error heading without source labels', async () => {
    const user = userEvent.setup()
    const onCopy = vi.fn()
    const onDismiss = vi.fn()

    render(<NoticeCard title="Ollama" message="Unable to connect." onCopy={onCopy} onDismiss={onDismiss} />)

    const alert = screen.getByRole('alert')
    expect(alert.querySelector('strong')).toHaveTextContent('Error')
    expect(alert).toHaveTextContent('Unable to connect.')
    expect(alert).not.toHaveTextContent('Ollama:')
    const copyButton = screen.getByRole('button', { name: 'Copy' })
    expect(copyButton).toHaveClass('button-base', 'button-icon-inline', 'button-error', 'button-x')
    expect(copyButton.querySelector('svg')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('offers a fix action (e.g. Open Settings for a speech permission) next to Copy and Dismiss (E2)', async () => {
    const user = userEvent.setup()
    const onAction = vi.fn()
    const onDismiss = vi.fn()

    render(<NoticeCard title="Speech recognition" message="Microphone access is off for Poutine." action={{ label: 'Open Settings', onClick: onAction }} onDismiss={onDismiss} />)

    const button = screen.getByRole('button', { name: 'Open Settings' })
    expect(button).toHaveClass('button-base', 'button-text')
    await user.click(button)
    expect(onAction).toHaveBeenCalledOnce()
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('allows a custom heading and dismiss label for aggregate notices', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()

    render(
      <NoticeCard
        title="Close all errors"
        heading="Close all errors"
        message="2 errors shown."
        dismissLabel="Close all errors"
        onDismiss={onDismiss}
      />,
    )

    const alert = screen.getByRole('alert')
    expect(alert.querySelector('strong')).toHaveTextContent('Close all errors')
    expect(alert).toHaveTextContent('2 errors shown.')

    await user.click(screen.getByRole('button', { name: 'Close all errors' }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('keeps error notice buttons in the error color scheme', () => {
    const css = readCssWithImports(resolve(__dirname, '../styles/field-controls.css'))
    const buttonCss = readCssWithImports(resolve(__dirname, '../styles/buttons.css'))

    expect(css).toMatch(/\.error-notice\s*{[^}]*touch-action:\s*none;/s)
    expect(css).toMatch(/\.error-notice span\s*{[^}]*white-space:\s*pre-wrap;[^}]*overflow-wrap:\s*anywhere;/s)
    expect(buttonCss).toMatch(/\.button-error\s*{[^}]*border-color:\s*color-mix\(in srgb, var\(--danger-text\) 38%, var\(--danger-border\)\);[^}]*background:\s*var\(--button-error-bg\);[^}]*color:\s*var\(--button-error-text\);/s)
    expect(buttonCss).toMatch(/\.button-error:hover:not\(:disabled\)\s*{[^}]*border-color:\s*var\(--type-color-danger\);[^}]*background:\s*var\(--button-error-hover-bg\);[^}]*color:\s*var\(--button-error-text\);/s)
  })

  it.each([
    ['left', -96, 0],
    ['right', 96, 0],
    ['down', 0, 96],
  ])('dismisses when swiped %s', (_direction, x, y) => {
    const onDismiss = vi.fn()
    render(<NoticeCard title="Ollama" message="Unable to connect." onDismiss={onDismiss} />)

    const alert = screen.getByRole('alert')
    fireEvent.pointerDown(alert, { pointerId: 1, clientX: 120, clientY: 40 })
    fireEvent.pointerMove(alert, { pointerId: 1, clientX: 120 + x, clientY: 40 + y })
    fireEvent.pointerUp(alert, { pointerId: 1, clientX: 120 + x, clientY: 40 + y })

    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('does not dismiss for short swipes or button taps', async () => {
    const user = userEvent.setup()
    const onCopy = vi.fn()
    const onDismiss = vi.fn()
    render(<NoticeCard title="Ollama" message="Unable to connect." onCopy={onCopy} onDismiss={onDismiss} />)

    const alert = screen.getByRole('alert')
    fireEvent.pointerDown(alert, { pointerId: 1, clientX: 120, clientY: 40 })
    fireEvent.pointerUp(alert, { pointerId: 1, clientX: 150, clientY: 48 })
    expect(onDismiss).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(onCopy).toHaveBeenCalledOnce()
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('shows an informational notice as a status, not an alert, and without the error wording', () => {
    render(<NoticeCard tone="info" title="Tabs restored" heading="Tabs restored" message="Reopened 2 tabs from your last session." onDismiss={vi.fn()} />)

    expect(screen.queryByRole('alert')).toBeNull()
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Tabs restored')
    expect(status).toHaveAttribute('data-tone', 'info')
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dismiss error' })).toBeNull()
  })

  describe('autoDismissMs (an Undo notice goes away by itself)', () => {
    function renderTimed(onDismiss = vi.fn()) {
      vi.useFakeTimers()
      render(<NoticeCard title="Deleted" heading="Deleted" message='"x" was deleted.' tone="info" action={{ label: 'Undo', onClick: vi.fn() }} onDismiss={onDismiss} autoDismissMs={5000} />)
      return { onDismiss, card: screen.getByRole('status') }
    }

    it('dismisses itself once the time is up, not before', () => {
      try {
        const { onDismiss } = renderTimed()
        act(() => { vi.advanceTimersByTime(4999) })
        expect(onDismiss).not.toHaveBeenCalled()
        act(() => { vi.advanceTimersByTime(1) })
        expect(onDismiss).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it('holds while the pointer is over it and starts the full time again once it leaves', () => {
      try {
        const { onDismiss, card } = renderTimed()
        act(() => { vi.advanceTimersByTime(4000) })
        fireEvent.pointerEnter(card)
        act(() => { vi.advanceTimersByTime(60_000) })
        expect(onDismiss).not.toHaveBeenCalled()
        fireEvent.pointerLeave(card)
        act(() => { vi.advanceTimersByTime(4999) })
        expect(onDismiss).not.toHaveBeenCalled()
        act(() => { vi.advanceTimersByTime(1) })
        expect(onDismiss).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it('holds while focus is inside it, also moving between its buttons', () => {
      try {
        const { onDismiss } = renderTimed()
        const undo = screen.getByRole('button', { name: 'Undo' })
        const dismiss = screen.getByRole('button', { name: 'Dismiss' })
        act(() => { undo.focus() })
        act(() => { dismiss.focus() })
        act(() => { vi.advanceTimersByTime(60_000) })
        expect(onDismiss).not.toHaveBeenCalled()
        act(() => { dismiss.blur() })
        act(() => { vi.advanceTimersByTime(5000) })
        expect(onDismiss).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it('stays without autoDismissMs', () => {
      vi.useFakeTimers()
      try {
        const onDismiss = vi.fn()
        render(<NoticeCard title="Sync" message="Failed." onDismiss={onDismiss} />)
        act(() => { vi.advanceTimersByTime(600_000) })
        expect(onDismiss).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })
  })
  it('a toast shows its message with only a close X, and only the X takes a click, so it cannot cover a control', () => {
    const onDismiss = vi.fn()
    render(<NoticeCard title="x" heading="No room" message="It opened here." tone="info" toast onCopy={vi.fn()} onDismiss={onDismiss} />)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('It opened here.')
    expect(status).toHaveAttribute('data-toast', 'true')
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Dismiss'])
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    const css = readCssWithImports(resolve(__dirname, '../styles/object-history-transcript.css'))
    expect(css).toMatch(/\.vault-error-tray > \.error-notice\[data-toast="true"\]\s*\{\s*pointer-events: none/u)
    expect(css).toMatch(/\.vault-error-tray > \.error-notice\[data-toast="true"\] \.error-notice-actions\s*\{\s*pointer-events: auto/u)
  })
})
