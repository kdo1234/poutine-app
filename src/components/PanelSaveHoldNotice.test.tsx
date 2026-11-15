import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetPanelSaveHoldsForTest, setPanelSaveHold } from '../app/panelSaveHold'
import { PanelSaveHoldNotice } from './PanelSaveHoldNotice'

describe('PanelSaveHoldNotice', () => {
  afterEach(() => resetPanelSaveHoldsForTest())

  it('shows nothing for a panel that is not held, and Saving… for one held by its own pending save', () => {
    const { container } = render(<PanelSaveHoldNotice panelId="task:one" />)
    expect(container).toBeEmptyDOMElement()
    act(() => setPanelSaveHold('task:one', { status: 'saving' }))
    expect(screen.getByRole('status')).toHaveTextContent('Saving…')
  })

  it('shows the reason with Retry and Close anyway for its own failure, and not for another panel', async () => {
    const retry = vi.fn()
    const closeAnyway = vi.fn()
    render(<><PanelSaveHoldNotice panelId="task:one" /><PanelSaveHoldNotice panelId="task:two" /></>)
    act(() => setPanelSaveHold('task:one', { status: 'failed', reason: 'EACCES: permission denied', retry, closeAnyway }))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save'.replace('’', "'") + ' — EACCES: permission denied')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await userEvent.click(screen.getByRole('button', { name: 'Close anyway' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(closeAnyway).toHaveBeenCalledTimes(1)
  })
})
