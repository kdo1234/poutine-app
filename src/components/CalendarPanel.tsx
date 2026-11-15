import { Fragment, type MouseEvent, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { InlineNotice } from './InlineNotice'
import { cx } from '../app/uiText'
import { useAppSetting } from '../app/useAppSetting'
import { weekdayHeads } from '../domain/dateDisplay'
import { weekStartStore } from '../services/appPreferenceStores'
import { localDateKey } from '../app/uiText'
import { calendarDayLabel, calendarSummary } from '../app/calendarEntries'
import type { CalendarEntry, CalendarFilterKey, CalendarFilters as CalendarFiltersValue } from '../app/types'
import { calendarKindLabel, calendarKinds } from '../app/calendarKinds'
import { uiHooks } from '../app/kindHooks/uiHooks.generated'
import { kindHookIfDeclared } from '../app/kindHooks/kindHooks'
import { TextButton } from './TextButton'
import { CheckboxInput } from './FormAtoms'
import { calendarTruncationNote } from './calendarTruncationNote'

export function CalendarFilters({ filters, onChange }: {
  filters: CalendarFiltersValue
  onChange: (key: CalendarFilterKey, value: boolean) => void
}) {
  return (
    <div className="calendar-kind-filters" aria-label="Calendar item filters">
      {calendarKinds.map((kind) => (
        <Fragment key={kind}>
          <CheckboxInput controlClassName="calendar-kind-filter" label={calendarKindLabel(kind)} checked={filters.kinds[kind]} onChange={(checked) => onChange(kind, checked)}>{calendarKindLabel(kind)}</CheckboxInput>
          {kindHookIfDeclared(uiHooks, kind, 'calendarFilterExtra')?.({ filters, onChange }, {})}
        </Fragment>
      ))}
    </div>
  )
}

export type CalendarPanelProps = {
  monthLabel: string
  calendarMode: 'calendar' | 'list'
  onSetMode: (mode: 'calendar' | 'list') => void
  onPrevMonth: () => void
  onNextMonth: () => void
  searchControl: ReactNode
  filters: CalendarFiltersValue
  onFilterChange: (key: CalendarFilterKey, value: boolean) => void
  workspaceReady: boolean
  visibleDates: Date[]
  currentMonth: number
  calendarEntriesByDate: Record<string, CalendarEntry[]>
  isDateVisible: (key: string) => boolean
  onOpenDate: (key: string) => void
  onDayContextMenu: (event: MouseEvent, key: string) => void
  listView: ReactNode
  /** Kinds whose month list was cut off at the calendar's per-kind cap. */
  truncatedKinds?: readonly string[]
}

export function CalendarPanel(props: CalendarPanelProps) {
  useAppSetting(weekStartStore)
  const {
    monthLabel, calendarMode, onSetMode, onPrevMonth, onNextMonth,
    searchControl, filters, onFilterChange, workspaceReady,
    visibleDates, currentMonth, calendarEntriesByDate, isDateVisible,
    onOpenDate, onDayContextMenu, listView, truncatedKinds,
  } = props
  return (
    <div className="panel-list-content panel-list-content-calendar">
      <div className="calendar-toolbar">
        <button type="button" className="button-base button-icon-action" aria-label="Previous month" onClick={onPrevMonth}><ChevronLeft data-directional size={16} /></button>
        <strong>{monthLabel}</strong>
        <button type="button" className="button-base button-icon-action" aria-label="Next month" onClick={onNextMonth}><ChevronRight data-directional size={16} /></button>
      </div>
      <div className="calendar-mode-toggle" role="group" aria-label="Calendar mode">
        <TextButton className={cx(calendarMode === 'calendar' && 'active button-selected')} onClick={() => onSetMode('calendar')}>Calendar</TextButton>
        <TextButton className={cx(calendarMode === 'list' && 'active button-selected')} onClick={() => onSetMode('list')}>List</TextButton>
      </div>
      {searchControl}
      <CalendarFilters filters={filters} onChange={onFilterChange} />
      {truncatedKinds && truncatedKinds.length > 0 ? <InlineNotice live>{calendarTruncationNote(truncatedKinds)}</InlineNotice> : null}
      {calendarMode === 'calendar' ? (
        <div className="calendar-grid inner-list-scroll">
          {/* Each day button names its weekday and date (A11-15); the column heads stay readable text, since
              iOS's accessibility audit reports visible text missing from the accessibility tree. */}
          {weekdayHeads().map((day) => <strong key={day}>{day}</strong>)}
          {visibleDates.map((date) => {
            const key = localDateKey(date)
            const entries = calendarEntriesByDate[key] ?? []
            const visible = isDateVisible(key)
            return (
              <button
                key={key}
                type="button"
                className={cx('calendar-day', date.getMonth() !== currentMonth && 'muted')}
                disabled={!workspaceReady || !visible}
                onClick={() => onOpenDate(key)}
                onContextMenu={(event) => onDayContextMenu(event, key)}
                aria-label={calendarDayLabel(date, entries)}
              >
                <span>{date.getDate()}</span>
                {entries.length > 0 ? <small>{calendarSummary(entries)}</small> : null}
              </button>
            )
          })}
        </div>
      ) : (
        listView
      )}
    </div>
  )
}
