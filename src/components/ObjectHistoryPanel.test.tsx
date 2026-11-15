import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { ObjectHistoryPanel } from './ObjectHistoryPanel'

const noop = vi.fn()

describe('ObjectHistoryPanel', () => {
  const historyProps = {
    title: 'Current task title',
    filePath: '/vault/task/task_12345678.toml',
    theme: 'light' as const,
    entries: [],
    leftRevision: 'worktree',
    rightRevision: 'worktree',
    leftContent: 'left',
    rightContent: 'right',
    loading: false,
    error: '',
    restoreDisabled: true,
    restoreDisabledReason: 'Choose a historical commit.',
    onClose: noop,
    onSelectLeft: noop,
    onSelectRight: noop,
    onRestore: noop,
    onShowChanges: noop,
  }

  it('opens outside a workspace tab in the shared centered popup, which Escape closes', () => {
    const onClose = vi.fn()
    render(
      <div className="app-shell">
        <ObjectHistoryPanel {...historyProps} onClose={onClose} />
      </div>,
    )

    const dialog = screen.getByRole('dialog', { name: /history for current task title/i })
    expect(dialog).toHaveClass('popup-frame', 'object-history-popup')
    fireEvent.keyDown(dialog, { key: 'Escape' })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('FR92: a blocked restore says why on screen and offers Restore after save for the chosen version', async () => {
    const onRestoreAfterSave = vi.fn()
    render(
      <div className="app-shell">
        <ObjectHistoryPanel {...historyProps} embedded leftRevision="r1" restoreBlocked restoreDisabledReason="This file has changes that aren't in History yet." onRestoreAfterSave={onRestoreAfterSave} />
      </div>,
    )

    expect(screen.getByRole('status')).toHaveTextContent("This file has changes that aren't in History yet.")
    await userEvent.click(screen.getByRole('button', { name: 'Restore after save' }))
    expect(onRestoreAfterSave).toHaveBeenCalledWith('r1')
  })

  it('keeps the close action outside the horizontally scrollable diff area', () => {
    render(
      <div className="app-shell" data-device-class="iphone">
        <ObjectHistoryPanel {...historyProps} />
      </div>,
    )

    const dialog = screen.getByRole('dialog', { name: /history for current task title/i })
    const closeButton = screen.getByRole('button', { name: /close history/i })
    const diffArea = screen.getByTestId('object-history-diff-text').closest('.object-history-diff')

    expect(dialog).toContainElement(closeButton)
    expect(diffArea).not.toContainElement(closeButton)
  })

  it('can render embedded in a workspace tab instead of a dialog overlay', () => {
    render(<ObjectHistoryPanel {...historyProps} embedded />)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: /history for current task title/i })).toHaveClass('object-history-panel')
    expect(screen.queryByRole('button', { name: /close history/i })).not.toBeInTheDocument()
  })

  it('shows a progress indicator instead of the empty message only while history content is loading', () => {
    const { rerender } = render(<ObjectHistoryPanel {...historyProps} loading embedded />)

    expect(screen.getByRole('status', { name: /loading history/i })).toBeInTheDocument()
    expect(screen.queryByText('No committed history for this object yet.')).toBeNull()

    rerender(<ObjectHistoryPanel {...historyProps} embedded />)
    expect(screen.queryByRole('status', { name: /loading history/i })).toBeNull()
    expect(screen.getByText('No committed history for this object yet.')).toBeInTheDocument()
  })

  it('shows a clear action for loading older object versions', async () => {
    const user = userEvent.setup()
    const onLoadOlder = vi.fn()
    render(<ObjectHistoryPanel {...historyProps} hasMore onLoadOlder={onLoadOlder} embedded />)

    await user.click(screen.getByRole('button', { name: /load older versions/i }))

    expect(onLoadOlder).toHaveBeenCalledTimes(1)
  })

  it('Show changes asks for a diff of the chosen version against the current text', async () => {
    const onShowChanges = vi.fn()
    render(<ObjectHistoryPanel {...historyProps} embedded onShowChanges={onShowChanges} />)
    await userEvent.click(screen.getByRole('button', { name: 'Show changes' }))
    expect(onShowChanges).toHaveBeenCalledTimes(1)
  })

  it('shows a stale marker when newer file history may be available', () => {
    render(<ObjectHistoryPanel {...historyProps} stale embedded />)

    expect(screen.getByText('New history may be available')).toBeInTheDocument()
  })

  it('mounts native iPhone history actions in the shared header anchor', () => {
    ;(globalThis as { Capacitor?: { isNativePlatform: () => boolean } }).Capacitor = { isNativePlatform: () => true }
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectHistoryPanel {...historyProps} />
      </DeviceClassContext.Provider>,
    )

    expect(document.querySelector('.native-panel-overflow-anchor')).toBeInTheDocument()
    expect(document.querySelector('.object-history-header')).toBeNull()
    expect(document.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(document.querySelector('.shared-panel-header')).toBeNull()
    delete (globalThis as { Capacitor?: unknown }).Capacitor
  })

  it('does not render duplicate embedded close in web-rendered iPhone action bar', () => {
    const onClose = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectHistoryPanel {...historyProps} embedded onClose={onClose} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.queryByRole('button', { name: /close history/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /more actions/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /close tab/i })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps diff controls and scroll area aligned and horizontally scrollable', () => {
    const css = readFileSync(resolve(__dirname, '../styles/object-history-transcript.css'), 'utf8')

    expect(css).toContain('--object-history-inline-margin: 12px')
    expect(css).toContain('--object-history-compare-label-width: 4ch')
    expect(css).not.toMatch(/--object-history-[\w-]*font-size:/)
    expect(css).toMatch(/\.object-history-controls\s*{[^}]*margin-inline:\s*var\(--object-history-inline-margin\)/s)
    expect(css).toMatch(/\.object-history-controls label\s*{[^}]*grid-template-columns:\s*var\(--object-history-compare-label-width\) minmax\(180px, 1fr\)/s)
    expect(css).toMatch(/\.object-history-diff\s*{[^}]*margin:\s*0 var\(--object-history-inline-margin\);/s)
    expect(css).toMatch(/\.object-history-diff\s*{[^}]*overflow-x:\s*auto/s)
    expect(css).toMatch(/\.object-history-diff\s*{[^}]*overflow-y:\s*auto/s)
    expect(css).toMatch(/\.object-history-empty,\s*\.object-history-stale,\s*\.object-history-progress\s*{[^}]*margin-inline:\s*var\(--object-history-inline-margin\)/s)
    expect(css).toMatch(/\.object-history-diff-text\s*{[^}]*width:\s*max\(100%, var\(--object-history-diff-min-width\)\)/s)
    expect(css).toMatch(/\.object-history-diff-text\s*{[^}]*margin:\s*0/s)
    expect(css).toMatch(/\.object-history-restore\s*{[^}]*font-size:\s*var\(--type-control-size\);[^}]*font-weight:\s*var\(--type-body-weight\)/s)
    expect(css).toMatch(/\.object-history-diff-text\s*{[^}]*font:\s*var\(--type-body-weight\) var\(--type-code-size\) \/ var\(--type-code-line-height\)/s)
  })
})
