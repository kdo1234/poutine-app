import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { ObjectFilterButton, ObjectListScroller, ObjectPreviewContent, ObjectPreviewRow, RelatedObjectList, SelectionCheckbox } from './ObjectList'
import { readModelUnavailableCopy } from '../services/readModel/readFailures'
import { at } from '../test/at';

function renderSwipeActionRow(deviceClass: 'ipad' | 'mac' = 'ipad', onAction = vi.fn()) {
  render(
    <DeviceClassContext.Provider value={deviceClass}>
      <ObjectPreviewRow
        item={{
          id: 'task_12345678',
          title: 'Call Maya',
          kind: 'task',
          swipeActions: { left: [{ id: 'pin', label: 'Pin', onClick: onAction }] },
        }}
      >
        <ObjectPreviewContent item={{ title: 'Call Maya' }} />
      </ObjectPreviewRow>
    </DeviceClassContext.Provider>,
  )
  return {
    onAction,
    row: screen.getByRole('button', { name: /Call Maya/i }),
  }
}

function swipeLeft(row: HTMLElement) {
  fireEvent.pointerDown(row, { button: 0, clientX: 160, clientY: 64, pointerId: 1, pointerType: 'touch' })
  fireEvent.pointerMove(row, { button: 0, clientX: 80, clientY: 66, pointerId: 1, pointerType: 'touch' })
  fireEvent.pointerUp(row, { button: 0, clientX: 80, clientY: 66, pointerId: 1, pointerType: 'touch' })
}

function swipeRight(row: HTMLElement) {
  fireEvent.pointerDown(row, { button: 0, clientX: 80, clientY: 66, pointerId: 2, pointerType: 'touch' })
  fireEvent.pointerMove(row, { button: 0, clientX: 150, clientY: 66, pointerId: 2, pointerType: 'touch' })
  fireEvent.pointerUp(row, { button: 0, clientX: 150, clientY: 66, pointerId: 2, pointerType: 'touch' })
}

function renderContextMenuRow(onContextMenu = vi.fn()) {
  render(
    <ObjectPreviewRow
      item={{ id: 'task_12345678', title: 'Call Maya', kind: 'task' }}
      onContextMenu={onContextMenu}
    >
      <ObjectPreviewContent item={{ title: 'Call Maya' }} />
    </ObjectPreviewRow>,
  )
  return {
    onContextMenu,
    row: screen.getByRole('button', { name: /Call Maya/i }),
  }
}

function pointerDownRow(row: HTMLElement, pointerType: 'mouse' | 'touch') {
  fireEvent.pointerDown(row, {
    button: 0,
    clientX: 32,
    clientY: 64,
    pointerId: 1,
    pointerType,
  })
}

describe('ObjectFilterButton', () => {
  it('uses shared filter class, active state, expanded state, and tooltip', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<ObjectFilterButton label="Tasks" active expanded onClick={onClick} />)

    const button = screen.getByRole('button', { name: 'Tasks filter options' })
    expect(button).toHaveClass('list-filter-button', 'is-active')
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(button).toHaveAttribute('data-tooltip', 'Filter')

    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('ObjectPreviewRow', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('draws no check in an unselected selection box', () => {
    const { container } = render(<SelectionCheckbox selected={false} />)
    expect(container.querySelectorAll('.dock-row-select-mark svg')).toHaveLength(0)
  })

  it('preserves dock row class compatibility and selection checkbox placement', () => {
    render(
      <ObjectPreviewRow
        item={{ id: 'task_12345678', title: 'Call Maya', kind: 'task' }}
        selected
        selectionMode
        contextHighlighted
        selectionCheckbox={<SelectionCheckbox selected />}
      >
        <ObjectPreviewContent item={{ title: 'Call Maya' }} />
      </ObjectPreviewRow>,
    )

    const row = screen.getByRole('button', { name: /Call Maya/i }).closest('.dock-row')
    expect(row).toHaveClass('dock-row', 'dock-row-multiline', 'dock-row-selection-mode', 'dock-row-bulk-selected', 'context-menu-target')
    expect(row?.querySelector('.dock-row-select-box')).toHaveAttribute('data-selected', 'true')
    // A selected box holds a drawn check; an unselected one is empty.
    expect(row?.querySelectorAll('.dock-row-select-mark svg')).toHaveLength(1)
    expect(row?.querySelector('input')).toBeNull()
    expect(screen.getByRole('button', { name: /Call Maya/i })).toHaveAttribute('aria-pressed', 'true')
  })

  it('is one button with no control inside it; Option-arrows on it move a reorderable row (A11-2, X8)', () => {
    const onMove = vi.fn(() => true)
    const onMoveAnnounce = vi.fn()
    const onClick = vi.fn()
    render(
      <ObjectPreviewRow item={{ id: 'task_1', title: 'Call Maya', kind: 'task' }} move={{ moves: ['up', 'down'], onMove }} onMoveAnnounce={onMoveAnnounce} onClick={onClick}>
        <ObjectPreviewContent item={{ title: 'Call Maya' }} />
      </ObjectPreviewRow>,
    )
    const row = screen.getByRole('button', { name: /^Call Maya/ })
    expect(row).toHaveClass('dock-row')
    expect(row.querySelector('button, [role="button"], a[href]')).toBeNull()
    expect(row.querySelector('.dock-row-move-handle')).toHaveAttribute('aria-hidden', 'true')
    expect(row).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')

    fireEvent.click(row)
    expect(onClick).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(row, { key: 'ArrowDown', altKey: true })
    expect(onMove).toHaveBeenLastCalledWith('down')
    expect(onMoveAnnounce).toHaveBeenLastCalledWith('Moved down: Call Maya')
    fireEvent.keyDown(row, { key: 'ArrowRight', altKey: true })
    fireEvent.keyDown(row, { key: 'ArrowUp' })
    expect(onMove).toHaveBeenCalledTimes(1)
  })

  it('indents on Option-Right even when a parent handler already cancelled the key', () => {
    const onMove = vi.fn(() => true)
    const onKeyDown = vi.fn((event: { preventDefault: () => void }) => event.preventDefault())
    render(
      <ObjectPreviewRow item={{ id: 'task_1', title: 'Call Maya', kind: 'task' }} move={{ moves: ['indent'], onMove }} onKeyDown={onKeyDown}>
        <ObjectPreviewContent item={{ title: 'Call Maya' }} />
      </ObjectPreviewRow>,
    )
    const row = screen.getByRole('button', { name: /^Call Maya/ })
    expect(fireEvent.keyDown(row, { key: 'ArrowRight', altKey: true })).toBe(false)
    expect(onMove).toHaveBeenCalledWith('indent')
  })

  it('opens the existing context menu handler from touch long press', () => {
    vi.useFakeTimers()
    const onContextMenu = vi.fn((event) => event.preventDefault())
    const { row } = renderContextMenuRow(onContextMenu)

    pointerDownRow(row, 'touch')

    act(() => {
      vi.advanceTimersByTime(424)
    })
    expect(onContextMenu).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(onContextMenu).toHaveBeenCalledTimes(1)
    expect(at(onContextMenu.mock.calls, 0)[0].clientX).toBe(32)
    expect(at(onContextMenu.mock.calls, 0)[0].clientY).toBe(64)
  })

  it('does not open touch context menus for mouse pointer down', () => {
    vi.useFakeTimers()
    const { onContextMenu, row } = renderContextMenuRow()

    pointerDownRow(row, 'mouse')
    act(() => {
      vi.advanceTimersByTime(425)
    })

    expect(onContextMenu).not.toHaveBeenCalled()
  })

  it('reveals left swipe actions and runs the selected action', async () => {
    const { row, onAction } = renderSwipeActionRow()
    swipeLeft(row)

    const action = screen.getByRole('button', { name: 'Pin' })
    expect(action).toHaveAttribute('tabIndex', '0')
    await userEvent.click(action)
    expect(onAction).toHaveBeenCalledTimes(1)
  })

  it('closes an open swipe row when tapped', async () => {
    const { row } = renderSwipeActionRow()
    swipeLeft(row)

    expect(document.querySelector('.dock-row-swipe-shell')).toHaveAttribute('data-swipe-open', 'left')
    await userEvent.click(row)

    expect(document.querySelector('.dock-row-swipe-shell')).not.toHaveAttribute('data-swipe-open')
    expect(screen.getByRole('button', { name: 'Pin', hidden: true })).toHaveAttribute('tabIndex', '-1')
  })

  it('closes an open swipe row when swiped back to the right', () => {
    const { row } = renderSwipeActionRow()
    swipeLeft(row)
    expect(document.querySelector('.dock-row-swipe-shell')).toHaveAttribute('data-swipe-open', 'left')

    swipeRight(row)

    expect(document.querySelector('.dock-row-swipe-shell')).not.toHaveAttribute('data-swipe-open')
    expect(screen.getByRole('button', { name: 'Pin', hidden: true })).toHaveAttribute('tabIndex', '-1')
  })

  it('does not render side swipe actions on Mac', () => {
    const { row } = renderSwipeActionRow('mac')

    expect(row).not.toHaveClass('dock-row-swipe-enabled')
    expect(document.querySelector('.dock-row-swipe-shell')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pin' })).not.toBeInTheDocument()
  })

  it('reveals a leading action on swipe right and keeps it off the trailing side', async () => {
    const onDone = vi.fn()
    const onDelete = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectPreviewRow
          item={{
            id: 'task_12345678',
            title: 'Call Maya',
            kind: 'task',
            swipeActions: {
              right: [{ id: 'toggle-done', label: 'Done', onClick: onDone }],
              left: [{ id: 'delete', label: 'Delete', onClick: onDelete }],
            },
          }}
        >
          <ObjectPreviewContent item={{ title: 'Call Maya' }} />
        </ObjectPreviewRow>
      </DeviceClassContext.Provider>,
    )
    const row = screen.getByRole('button', { name: /Call Maya/i })
    expect(screen.getByRole('button', { name: 'Done', hidden: true }).parentElement).toHaveClass('dock-row-swipe-actions-start')
    expect(screen.getByRole('button', { name: 'Delete', hidden: true }).parentElement).toHaveClass('dock-row-swipe-actions-end')

    swipeRight(row)
    expect(document.querySelector('.dock-row-swipe-shell')).toHaveAttribute('data-swipe-open', 'right')
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onDone).toHaveBeenCalledTimes(1)

    swipeLeft(row)
    expect(document.querySelector('.dock-row-swipe-shell')).toHaveAttribute('data-swipe-open', 'left')
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('closes an open left row on a small swipe right', () => {
    const { row } = renderSwipeActionRow()
    swipeLeft(row)
    expect(document.querySelector('.dock-row-swipe-shell')).toHaveAttribute('data-swipe-open', 'left')

    fireEvent.pointerDown(row, { button: 0, clientX: 40, clientY: 66, pointerId: 3, pointerType: 'touch' })
    fireEvent.pointerMove(row, { button: 0, clientX: 58, clientY: 66, pointerId: 3, pointerType: 'touch' })
    fireEvent.pointerUp(row, { button: 0, clientX: 58, clientY: 66, pointerId: 3, pointerType: 'touch' })

    expect(document.querySelector('.dock-row-swipe-shell')).not.toHaveAttribute('data-swipe-open')
  })
})

describe('ObjectListScroller', () => {
  it('renders shared empty state and rows through the virtualized list shell', () => {
    const { rerender } = render(
      <ObjectListScroller<{ id: string; title: string }> items={[]} itemKey={(item) => item.id} emptyLabel="No notes">
        {(item) => <span>{item.title}</span>}
      </ObjectListScroller>,
    )

    expect(screen.getByText('No notes')).toHaveClass('dock-empty')

    rerender(
      <ObjectListScroller items={[{ id: 'note_12345678', title: 'Meeting note' }]} itemKey={(item) => item.id}>
        {(item) => <span>{item.title}</span>}
      </ObjectListScroller>,
    )

    expect(screen.getByText('Meeting note')).toBeInTheDocument()
  })

  it('offers Retry and Rebuild Index only on a list the vault index could not answer (SE8)', () => {
    const requests: unknown[] = []
    const onRequest = (event: Event) => { requests.push((event as CustomEvent).detail) }
    window.addEventListener('poutine:app-command-request', onRequest)
    try {
      const { rerender } = render(
        <ObjectListScroller<{ id: string }> items={[]} itemKey={(item) => item.id} emptyLabel={readModelUnavailableCopy.failed}>
          {(item) => <span>{item.id}</span>}
        </ObjectListScroller>,
      )
      expect(screen.getByText(readModelUnavailableCopy.failed)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Rebuild Index' }))
      expect(requests).toHaveLength(1)
      expect(readModelUnavailableCopy.failed).not.toMatch(/being rebuilt|try again shortly/iu)

      rerender(
        <ObjectListScroller<{ id: string }> items={[]} itemKey={(item) => item.id} emptyLabel={readModelUnavailableCopy.rebuilding}>
          {(item) => <span>{item.id}</span>}
        </ObjectListScroller>,
      )
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    } finally {
      window.removeEventListener('poutine:app-command-request', onRequest)
    }
  })
})

describe('RelatedObjectList', () => {
  it('preserves related list header and action structure', () => {
    render(
      <RelatedObjectList label="Related tasks" heading="Tasks" actions={<button type="button">New</button>}>
        <p>Rows</p>
      </RelatedObjectList>,
    )

    const list = screen.getByLabelText('Related tasks')
    expect(list).toHaveClass('related-list', 'related-list-compact')
    expect(list.querySelector('.related-list-header h2')).toHaveTextContent('Tasks')
    expect(list.querySelector('.related-list-header-actions')).toHaveTextContent('New')
  })
})
