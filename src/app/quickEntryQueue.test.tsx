import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { QuickEntryDialog } from '../components/QuickEntryDialog'
import { enqueueQuickEntryRequest, finishQuickEntryRequest, useQuickEntryQueue, type QuickEntryRequestInput } from './quickEntryQueue'

describe('quickEntryQueue', () => {
  it('queues a request behind the open one instead of replacing it', () => {
    const first = enqueueQuickEntryRequest([], { text: 'First', source: 'manual' }, 'a')
    const second = enqueueQuickEntryRequest(first, { text: 'Second', source: 'mac-clipboard' }, 'b')
    expect(second.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(finishQuickEntryRequest(second, 'a').map((entry) => entry.id)).toEqual(['b'])
  })

  it('never queues the same share twice (main sends it again after a reload)', () => {
    const queue = enqueueQuickEntryRequest([], { text: 'Shared', source: 'share', shareId: '1-A.json' }, 'a')
    expect(enqueueQuickEntryRequest(queue, { text: 'Shared', source: 'share', shareId: '1-A.json' }, 'b')).toBe(queue)
  })

  it('an empty request or the same content again while the dialog is open adds nothing', () => {
    const queue = enqueueQuickEntryRequest([], { text: 'Clipboard', source: 'mac-clipboard' }, 'a')
    expect(enqueueQuickEntryRequest(queue, { source: 'manual' }, 'b')).toBe(queue)
    expect(enqueueQuickEntryRequest(queue, { text: 'Clipboard', source: 'mac-clipboard' }, 'c')).toBe(queue)
  })

  it('two shares are both shown, one at a time, and the open draft is never replaced; each share is acknowledged once saved or discarded', async () => {
    const user = userEvent.setup()
    const acknowledge = vi.fn()
    const onSubmit = vi.fn()
    let enqueue: ((request: QuickEntryRequestInput) => void) | null = null
    function Harness() {
      const queue = useQuickEntryQueue(acknowledge)
      enqueue = queue.enqueue
      const request = queue.current
      return (
        <QuickEntryDialog
          open={Boolean(request)}
          request={request}
          waiting={queue.waiting}
          onClose={() => { if (request) queue.finish(request, 'discarded') }}
          onSubmit={(value) => {
            onSubmit(value)
            if (request) queue.finish(request, 'saved')
          }}
        />
      )
    }
    render(<Harness />)
    act(() => enqueue!({ text: 'First share', source: 'share', shareId: '1-A.json' }))
    const textbox = screen.getByRole('textbox', { name: /^quick entry text$/i })
    await user.type(textbox, ' with my edit')

    // A second share and a Quick Entry press arrive while the user is typing.
    act(() => enqueue!({ text: 'Second share', source: 'share', shareId: '2-B.json' }))
    act(() => enqueue!({ text: 'Clipboard text', source: 'mac-clipboard' }))
    expect(textbox).toHaveValue('First share with my edit')
    expect(screen.getByText('2 more waiting')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'First share with my edit' }))
    expect(acknowledge).toHaveBeenCalledWith('1-A.json')
    expect(screen.getByRole('textbox', { name: /^quick entry text$/i })).toHaveValue('Second share')

    await user.click(screen.getByRole('button', { name: /^cancel$/i }))
    expect(acknowledge).toHaveBeenCalledWith('2-B.json')
    expect(screen.getByRole('textbox', { name: /^quick entry text$/i })).toHaveValue('Clipboard text')
    expect(screen.queryByText(/more waiting/u)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^cancel$/i }))
    expect(acknowledge).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('textbox', { name: /^quick entry text$/i })).not.toBeInTheDocument()
  })
})
