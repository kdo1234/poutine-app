import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DatePanel, type DatePanelDeps } from './DatePanel'
import { calendarKindToggles } from '../../app/calendarKinds'
import type { CalendarEntry, DockListItem, WorkspacePanel } from '../../app/types'
import { readModelListLoadingLabel } from '../../app/readModelListRows'
import { readModelUnavailableMessage } from '../../services/readModel/readFailures'
import { at } from '../../test/at';
import { registerObjectCreateAction } from '../../app/actions/objectActions'
import { panelActionSpies } from '../../app/panelActions.testkit'

const panel: Extract<WorkspacePanel, { type: 'date' }> = { type: 'date', id: 'panel_date', vaultId: 'vault_test', date: '2026-05-30' }

function entry(overrides: Partial<CalendarEntry> = {}): CalendarEntry {
  return {
    id: 'entry_one',
    kind: 'task',
    date: '2026-05-30',
    title: 'Standup meeting',
    meta: 'Task · 9:00 AM',
    open: () => {},
    ...overrides,
  }
}

const createObject = vi.fn()
const openObjectChatMenu = vi.fn()

function makeDeps(entries: CalendarEntry[]): DatePanelDeps {
  const navActions = panelActionSpies().navActions
  registerObjectCreateAction(navActions, createObject)
  navActions.register('chat.open-menu', (_target, args) => {
    const { event, kind, id, title } = args as { event: unknown; kind: string; id: string; title: string }
    openObjectChatMenu(event, kind, id, title)
  })
  return {
    workspaceReady: true,
    calendarEntriesForDate: (date: string) => ({ entries: date === '2026-05-30' ? entries : [], availability: 'ready' as const }),
    calendarFilters: { kinds: calendarKindToggles(true), openTasksOnly: false },
    updateCalendarFilter: vi.fn(),
    renderDockList: (items: DockListItem[], options?: { emptyLabel?: string; paginationKey?: string; className?: string }) =>
      items.length === 0 ? (
        <p>{options?.emptyLabel}</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.id}>{item.title}</li>
          ))}
        </ul>
      ),
    renderDockListSelectionToggle: vi.fn((_key: string, items: DockListItem[]) => items.some((item: DockListItem) => item.kind)
      ? <button type="button">Select</button>
      : null),
    navActions,
    renderPanelShell: (_panel, _title, _icon, children) => <div>{children}</div>,
  }
}

function renderDatePanelWithHeaderActions(entries: CalendarEntry[] = [entry()]) {
  const deps = makeDeps(entries)
  render(
    <DatePanel
      panel={panel}
      deps={{
        ...deps,
        renderPanelShell: (_panel, _title, _icon, children, _kindLabel, _rawAction, headerActions) => (
          <div>
            <div aria-label="Header actions">{headerActions}</div>
            {children}
          </div>
        ),
      }}
    />,
  )
  return deps
}

describe('DatePanel search', () => {
  it('renders a search field for the day', () => {
    render(<DatePanel panel={panel} deps={makeDeps([entry()])} />)
    expect(screen.getByLabelText('Search this day')).toBeInTheDocument()
  })

  it('renders through the shared list body role', () => {
    const deps = makeDeps([entry()])
    const renderPanelShell = vi.fn((_panel, _title, _icon, children) => <div>{children}</div>)
    render(<DatePanel panel={panel} deps={{ ...deps, renderPanelShell }} />)

    expect(renderPanelShell).toHaveBeenCalledWith(
      panel,
      expect.any(String),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      undefined,
      expect.anything(),
      undefined,
      true,
      { bodyRole: 'list' },
    )
  })

  it('puts day actions in the overflow menu instead of visible header buttons', async () => {
    const user = userEvent.setup()
    renderDatePanelWithHeaderActions()

    expect(screen.queryByRole('button', { name: 'New task' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More actions' }))

    await user.click(screen.getByRole('menuitem', { name: 'New task' }))
    await vi.waitFor(() => expect(createObject).toHaveBeenCalledWith('task', { dueDate: '2026-05-30' }))

    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Chat about day' }))
    expect(openObjectChatMenu).toHaveBeenCalledWith(expect.anything(), 'day', '2026-05-30', expect.any(String))
  })

  it('exposes day actions through the shared overflow action bar', async () => {
    const user = userEvent.setup()
    renderDatePanelWithHeaderActions()

    expect(screen.queryByRole('button', { name: 'Close Tab' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menuitem', { name: 'New task' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Chat about day' })).toBeInTheDocument()
  })

  it('passes day entries to the shared preview row data without custom icons', () => {
    const renderDockList = vi.fn((items: DockListItem[]) => <div>{items[0]?.title}</div>)
    const renderAddTaskRow = vi.fn((..._args: unknown[]) => null)
    const metaItems = [{ id: 'task', label: 'Task: Review launch' }]
    render(
      <DatePanel
        panel={panel}
        deps={{ ...makeDeps([entry({ kind: 'note', metaItems })]), renderDockList, renderAddTaskRow }}
      />,
    )
    expect(renderAddTaskRow).toHaveBeenCalledWith({ dueDate: '2026-05-30' })

    expect(renderDockList).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'entry_one',
        title: 'Standup meeting',
        metaItems,
        kind: 'note',
      }),
    ], expect.objectContaining({ className: 'main-dock-list', paginationKey: expect.stringContaining('day:2026-05-30') }))
    expect(at(renderDockList.mock.calls, 0)[0][0]).not.toHaveProperty('icon')
  })

  it('opens a day entry in the placement its click or menu row chose (item 83)', () => {
    const renderDockList = vi.fn((items: DockListItem[]) => <div>{items[0]?.title}</div>)
    const open = vi.fn()
    render(<DatePanel panel={panel} deps={{ ...makeDeps([entry({ open })]), renderDockList }} />)
    const row = at(at(renderDockList.mock.calls, 0)[0], 0)
    row.onOpenWithMode?.('same-group')
    row.onOpenWithMode?.('replace-current')
    expect(open.mock.calls).toEqual([['same-group'], ['replace-current']])
  })

  it('uses one stable day list key for multi-select and list rendering', () => {
    const renderDockList = vi.fn((items: DockListItem[]) => <div>{items[0]?.title}</div>)
    const renderDockListSelectionToggle = vi.fn((_key: string, _items: DockListItem[]) => <button type="button">Select</button>)
    render(
      <DatePanel
        panel={panel}
        deps={{ ...makeDeps([entry({ id: 'a' }), entry({ id: 'b', title: 'Planning' })]), renderDockList, renderDockListSelectionToggle }}
      />,
    )

    const selectKey = at(renderDockListSelectionToggle.mock.calls, 0)[0]
    expect(selectKey).toMatch(/^day:2026-05-30::2:a,b:a,b$/)
    expect(renderDockList).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ className: 'main-dock-list', paginationKey: selectKey }))
  })

  it('live-filters the day\'s entries by query', async () => {
    const user = userEvent.setup()
    render(
      <DatePanel
        panel={panel}
        deps={makeDeps([
          entry({ id: 'a', title: 'Standup meeting' }),
          entry({ id: 'b', title: 'Lunch with Sam', meta: 'Event · 12:30 PM' }),
        ])}
      />,
    )

    expect(screen.getByText('Standup meeting')).toBeInTheDocument()
    expect(screen.getByText('Lunch with Sam')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Search this day'), 'lunch')

    expect(screen.queryByText('Standup meeting')).not.toBeInTheDocument()
    expect(screen.getByText('Lunch with Sam')).toBeInTheDocument()
  })

  it('restores the full list when the query is cleared', async () => {
    const user = userEvent.setup()
    render(
      <DatePanel
        panel={panel}
        deps={makeDeps([
          entry({ id: 'a', title: 'Standup meeting' }),
          entry({ id: 'b', title: 'Lunch with Sam' }),
        ])}
      />,
    )

    const input = screen.getByLabelText('Search this day')
    await user.type(input, 'lunch')
    expect(screen.queryByText('Standup meeting')).not.toBeInTheDocument()

    await user.clear(input)
    expect(screen.getByText('Standup meeting')).toBeInTheDocument()
    expect(screen.getByText('Lunch with Sam')).toBeInTheDocument()
  })

  it('shows the shared loading and unavailable labels instead of an empty day (READ-5)', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<DatePanel panel={panel} deps={{ ...makeDeps([]), calendarEntriesForDate: () => ({ entries: [], availability: 'loading' }) }} />)
    expect(screen.getByText(readModelListLoadingLabel)).toBeInTheDocument()
    expect(screen.queryByText('Nothing on this day')).not.toBeInTheDocument()

    rerender(<DatePanel panel={panel} deps={{ ...makeDeps([]), calendarEntriesForDate: () => ({ entries: [], availability: 'failed' }) }} />)
    expect(screen.getByText(readModelUnavailableMessage)).toBeInTheDocument()
    expect(screen.queryByText('Nothing on this day')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Search this day'), 'lunch')
    expect(screen.getByText(readModelUnavailableMessage)).toBeInTheDocument()
    expect(screen.queryByText('No matches')).not.toBeInTheDocument()
  })

  it('keeps the empty-day and no-match labels when the read succeeded', async () => {
    const user = userEvent.setup()
    render(<DatePanel panel={panel} deps={makeDeps([])} />)
    expect(screen.getByText('Nothing on this day')).toBeInTheDocument()

    render(<DatePanel panel={panel} deps={makeDeps([entry()])} />)
    await user.type(at(screen.getAllByLabelText('Search this day'), 1), 'zzzz')
    expect(screen.getByText('No matches')).toBeInTheDocument()
  })
})
