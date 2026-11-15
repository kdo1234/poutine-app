import { shellCallbacks } from '../../app/actions/shellActions'
import { useMemo, useState, type ReactNode } from 'react'
import { MessageSquare, Plus } from 'lucide-react'
import { ObjectReferenceKindIcon } from '../ObjectKindIcon'
import type { CalendarEntry, CalendarFilterKey, CalendarFilters, DockListItem, WorkspacePanel } from '../../app/types'
import { listRowItem } from '../dockItem'
import type { RenderPanelShell } from '../../app/renderPanelShell'
import { CalendarFilters as CalendarFiltersControl } from '../CalendarPanel'
import { PhoneActionBar } from '../ObjectDetailPanel'
import { phoneActionBarItem, phoneCloseActionItem } from '../phoneActionBarModel'
import { ObjectListToolbar } from '../ObjectList'
import { SearchInput } from '../SearchInput'
import { formatLocalDate } from '../../domain/dateDisplay'
import { filterCalendarEntries } from '../../domain/calendarEntryFilter'
import { readModelListAvailabilityLabel, type ReadModelListAvailability } from '../../app/readModelListRows'
import type { InlineTaskScope } from '../../domain/inlineTaskScope'
import type { ActionRegistry } from '../../app/actions/actionRegistry'
import { createObjectAction } from '../../app/actions/objectActions'
import { runPanelAction } from '../../app/panelLifecycle'

export interface DatePanelDeps {
  workspaceReady: boolean
  /** The day's entries (the calendar's month when the day is on its grid, else that day's own bounded read) and whether that read has answered. */
  calendarEntriesForDate: (date: string) => { entries: CalendarEntry[]; availability: ReadModelListAvailability }
  calendarFilters: CalendarFilters
  updateCalendarFilter: (key: CalendarFilterKey, value: boolean) => void
  renderDockList: (items: DockListItem[], options?: { emptyLabel?: string; paginationKey?: string; className?: string }) => ReactNode
  renderAddTaskRow?: (scope: InlineTaskScope) => ReactNode
  renderDockListSelectionToggle: (key: string, items: DockListItem[]) => ReactNode
  navActions: ActionRegistry
  renderPanelShell: RenderPanelShell
}

/**
 * Owns the date page search box and live-filters that day's entries. State is
 * local to this component (and reset per day via a `key` on the date), so one
 * day's query never leaks into another panel.
 */
function DateEntryList({
  date,
  entries,
  availability,
  workspaceReady,
  renderDockList,
  renderAddTaskRow,
  renderDockListSelectionToggle,
}: {
  date: string
  entries: CalendarEntry[]
  availability: ReadModelListAvailability
  workspaceReady: boolean
  renderDockList: DatePanelDeps['renderDockList']
  renderAddTaskRow: DatePanelDeps['renderAddTaskRow']
  renderDockListSelectionToggle: DatePanelDeps['renderDockListSelectionToggle']
}): ReactNode {
  const [query, setQuery] = useState('')
  const visibleEntries = useMemo(() => filterCalendarEntries(entries, query), [entries, query])
  const visibleItems = useMemo(() => visibleEntries.map((entry) => listRowItem({
    id: entry.id,
    title: entry.title,
    meta: entry.meta,
    metaItems: entry.metaItems,
    kind: entry.kind,
    className: entry.className,
    open: (_id, mode) => entry.open(mode),
  })), [visibleEntries])
  const dayListKey = useMemo(() => {
    const ids = visibleItems.map((item) => item.id)
    return `day:${date}:${query.trim()}:${ids.length}:${ids.slice(0, 8).join(',')}:${ids.slice(-8).join(',')}`
  }, [date, query, visibleItems])
  const emptyLabel = readModelListAvailabilityLabel(availability) ?? (query.trim() ? 'No matches' : 'Nothing on this day')
  return (
    <>
      <ObjectListToolbar>
        <SearchInput
          label="Search this day"
          value={query}
          placeholder="Search this day"
          disabled={!workspaceReady}
          onChange={setQuery}
        />
        {renderDockListSelectionToggle(dayListKey, visibleItems)}
      </ObjectListToolbar>
      {renderAddTaskRow?.({ dueDate: date })}
      {renderDockList(visibleItems, { className: 'main-dock-list', emptyLabel, paginationKey: dayListKey })}
    </>
  )
}

export function DatePanel({ panel, deps }: { panel: Extract<WorkspacePanel, { type: 'date' }>; deps: DatePanelDeps }): ReactNode {
  const date = panel.date
  const { entries, availability } = deps.calendarEntriesForDate(date)
  const title = formatLocalDate(date, 'weekdayDate') ?? date
  const body = (
    <div className="panel-list-content panel-list-content-date">
      <CalendarFiltersControl filters={deps.calendarFilters} onChange={deps.updateCalendarFilter} />
      <DateEntryList
        key={date}
        date={date}
        entries={entries}
        availability={availability}
        workspaceReady={deps.workspaceReady}
        renderDockList={deps.renderDockList}
        renderAddTaskRow={deps.renderAddTaskRow}
        renderDockListSelectionToggle={deps.renderDockListSelectionToggle}
      />
    </div>
  )
  // Reuse the shared object/chat panel action bar: PhoneActionBar pulls the `close`
  // action out as the native X and renders the rest under the ellipsis, so the day
  // screen gets the same X-left-of-... header as object panels (no bespoke chrome).
  const headerActions = (
    <PhoneActionBar
      persistKey={`date:${date}:actions`}
      actions={[
        phoneCloseActionItem(() => runPanelAction(deps.navActions, 'panel.close', panel.id), { iconSize: 16 }),
        phoneActionBarItem('new-task', <Plus size={16} />, 'plus', 'New task', { disabled: !deps.workspaceReady, onClick: () => void createObjectAction(deps.navActions, 'task', { dueDate: date }) }),
        phoneActionBarItem('chat-day', <MessageSquare size={16} />, 'message', 'Chat about day', { disabled: !deps.workspaceReady, onClick: (event) => void shellCallbacks(deps.navActions).openObjectChatMenu(event, 'day', date, title) }),
      ]}
    />
  )
  return deps.renderPanelShell(
    panel,
    title,
    <ObjectReferenceKindIcon kind="day" size={16} />,
    body,
    title,
    undefined,
    headerActions,
    undefined,
    true,
    { bodyRole: 'list' },
  )
}
