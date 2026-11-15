import { useMemo, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { cx } from '../app/uiText'
import { useAppSetting } from '../app/useAppSetting'
import { weekdayHeads } from '../domain/dateDisplay'
import { objectRowTitle } from '../domain/objectTitles'
import { weekStartStore } from '../services/appPreferenceStores'
import type { TaskCalendarModel } from '../app/taskCalendarPanelModel'
import type { WorkspaceOpenMode } from '../app/types'
import { useObjectLink } from './useObjectLink'
import { nowDate } from '../domain/dateKeys'

/** A task chip in the month grid: an object link (click mapping, middle-click, the task's menu on right-click or long-press). */
function TaskCalendarTask({ task, className, disabled, onOpenTask }: { task: { id: string; name: string }; className?: string; disabled: boolean; onOpenTask: (taskId: string, mode?: WorkspaceOpenMode) => void }) {
  const title = objectRowTitle('task', { id: task.id, title: task.name })
  const link = useObjectLink({ kind: 'task', id: task.id, title }, (mode) => onOpenTask(task.id, mode))
  return (
    <button type="button" className={cx('button-base button-chip task-calendar-task', className)} disabled={disabled} data-tooltip={title} {...link}>
      {title}
    </button>
  )
}

// Month-grid calendar view mode for the tasks main list panel. Each panel
// instance owns its month anchor. Clicking a day opens that date panel;
// clicking a task chip opens the task. Shown where `taskListModes.calendar` allows
// (Mac, iPad); elsewhere (iPhone, or a mode synced from a Mac) it renders the list fallback.
export function TaskCalendarView({ queryMonth, workspaceReady, onOpenDate, onOpenTask, fallback }: {
  queryMonth: (anchor: Date) => TaskCalendarModel
  workspaceReady: boolean
  onOpenDate: (dateKey: string) => void
  onOpenTask: (taskId: string, mode?: WorkspaceOpenMode) => void
  fallback: ReactNode
}) {
  const { taskListModes } = usePlatformUiPolicy()
  const weekStart = useAppSetting(weekStartStore)
  const [anchor, setAnchor] = useState(() => {
    const now = nowDate()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  })
  const enabled = taskListModes.calendar
  // weekStart is read inside queryMonth (the grid's first column), so a change must recompute the month.
  const model = useMemo(
    () => (enabled ? queryMonth(anchor) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- weekStart is not read here but by queryMonth
    [enabled, queryMonth, anchor, weekStart],
  )
  if (!enabled || !model) return <>{fallback}</>

  function shiftMonth(offset: number) {
    setAnchor((current) => new Date(current.getFullYear(), current.getMonth() + offset, 1))
  }

  return (
    <div className="task-calendar" aria-label="Task calendar">
      <div className="calendar-toolbar">
        <button type="button" className="button-base button-icon-action" aria-label="Previous month" onClick={() => shiftMonth(-1)}><ChevronLeft data-directional size={16} /></button>
        <strong>{model.monthLabel}</strong>
        <button type="button" className="button-base button-icon-action" aria-label="Next month" onClick={() => shiftMonth(1)}><ChevronRight data-directional size={16} /></button>
      </div>
      {model.error ? <p className="task-calendar-error">Task calendar unavailable: {model.error}</p> : null}
      {model.overdueTasks.length > 0 ? (
        <section className="task-calendar-overdue" aria-label="Overdue tasks">
          <h2>Overdue</h2>
          <div className="task-calendar-day-tasks">
            {model.overdueTasks.map((task) => (
              <TaskCalendarTask key={task.id} task={task} className="preview-pill-overdue" disabled={!workspaceReady} onOpenTask={onOpenTask} />
            ))}
          </div>
        </section>
      ) : null}
      <div className="calendar-grid task-calendar-grid inner-list-scroll">
        {weekdayHeads().map((day) => <strong key={day}>{day}</strong>)}
        {model.days.map((day) => (
          <div key={day.key} className={cx('calendar-day', 'task-calendar-day', !day.inMonth && 'muted', day.isToday && 'task-calendar-day-today')}>
            <button
              type="button"
              className="task-calendar-day-number"
              aria-label={`Open ${day.key}`}
              disabled={!workspaceReady}
              onClick={() => onOpenDate(day.key)}
            >
              {day.dayOfMonth}
            </button>
            {day.tasks.length > 0 ? (
              <div className="task-calendar-day-tasks">
                {day.tasks.map((task) => (
                  <TaskCalendarTask key={task.id} task={task} disabled={!workspaceReady} onOpenTask={onOpenTask} />
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}
