import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Flame } from 'lucide-react'
import { DAILY_GOAL_POINTS, EMPTY_DAY, dayPoints, heatmapColumns, heatmapKeyTarget } from '../activity/activityLog'
import { TextButton } from '../../components/TextButton'
import { deviceStorage, deviceStorageKeys } from '../../services/deviceStore'
import type { LearnActivity } from '../activity/useLearnActivity'
import '../feedback/feedback.css'
import { daySummary } from './daySummary'

const WEEKS = 53
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function readCollapsed(): boolean {
  try {
    return deviceStorage()?.getItem(deviceStorageKeys.learnActivityCollapsed.name) === 'true'
  } catch {
    // best-effort: a local UI preference: storage unavailable reads as the default
    return false
  }
}

function prettyDate(key: string): string {
  const [y = 0, m = 1, d = 0] = key.split('-').map(Number)
  return `${MONTHS[m - 1] ?? ''} ${d}, ${y}`
}

/** The shown (not future) day whose square is nearest a tap point, in viewport coordinates. */
function nearestDay(grid: HTMLElement, x: number, y: number): string | null {
  let best: string | null = null
  let bestDistance = Infinity
  for (const cell of grid.querySelectorAll<HTMLElement>('[data-date]:not([data-future])')) {
    const rect = cell.getBoundingClientRect()
    const distance = (x - (rect.left + rect.width / 2)) ** 2 + (y - (rect.top + rect.height / 2)) ** 2
    if (distance < bestDistance) {
      bestDistance = distance
      best = cell.dataset.date ?? null
    }
  }
  return best
}

/**
 * Daily progress at the top of the Learn path: today's goal, the daily streak (one rest day a
 * week), and a GitHub-style heatmap of the last year; tap a day to see what you did. Data comes from
 * `useLearnActivity`; this component only renders and owns its collapsed/selected state.
 *
 * The heatmap stays dense (11 px squares) by being one control, not 371 tiny buttons: the whole
 * grid takes the tap and picks the nearest day, so a finger never has to hit a square (44 pt
 * touch targets); with a keyboard it is one tab stop whose arrow keys move the selected day, and
 * `aria-activedescendant` names that day. The squares themselves are not interactive.
 */
export function ActivityCard({ activity }: { activity: LearnActivity }): ReactNode {
  const { byDate, todayKey, today, streak } = activity
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [selected, setSelected] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const cellIdBase = useId()
  const revealSelected = useRef(false)
  const columns = useMemo(() => heatmapColumns(byDate, todayKey, WEEKS), [byDate, todayKey])
  const points = dayPoints(today)
  const goalShare = Math.min(1, points / DAILY_GOAL_POINTS)

  useEffect(() => {
    // Narrow screens scroll the grid; start at this week, not a year ago.
    const scroller = scrollRef.current
    if (scroller) scroller.scrollLeft = scroller.scrollWidth
  }, [collapsed])

  const toggle = () => {
    const next = !collapsed
    setCollapsed(next)
    try {
      deviceStorage()?.setItem(deviceStorageKeys.learnActivityCollapsed.name, String(next))
    } catch {
      // best-effort: a local UI preference: storage unavailable, the choice lasts until reload
    }
  }

  const selectedKey = selected ?? todayKey
  const selectedCounts = byDate.get(selectedKey) ?? EMPTY_DAY
  const cellId = (date: string) => `${cellIdBase}-day-${date}`
  const firstKey = columns[0]?.[0]?.date ?? todayKey

  useEffect(() => {
    // A day chosen with the keyboard may be scrolled out of a narrow grid; bring it into view.
    if (!revealSelected.current) return
    revealSelected.current = false
    document.getElementById(cellId(selectedKey))?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  })

  const selectAt = (event: MouseEvent<HTMLDivElement>) => {
    // A tap on a square (or VoiceOver activating one) names its day; a tap between squares picks the nearest.
    const square = (event.target as Element).closest<HTMLElement>('[data-date]')
    const date = square && !square.dataset.future ? square.dataset.date : nearestDay(event.currentTarget, event.clientX, event.clientY)
    if (date) setSelected(date)
  }

  const moveSelection = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = heatmapKeyTarget(event.key, selectedKey, firstKey, todayKey)
    if (next === null) return
    event.preventDefault()
    revealSelected.current = true
    setSelected(next)
  }

  return (
    <section className="learn-activity" aria-label="Daily progress">
      <header className="learn-activity-header">
        <TextButton
          className="button-borderless learn-activity-toggle"
          aria-expanded={!collapsed}
          icon={collapsed ? <ChevronRight data-directional size={14} /> : <ChevronDown size={14} />}
          onClick={toggle}
        >
          Today
        </TextButton>
        <span
          className="learn-activity-goal"
          role="meter"
          aria-label="Daily goal"
          aria-valuemin={0}
          aria-valuemax={DAILY_GOAL_POINTS}
          aria-valuenow={Math.min(points, DAILY_GOAL_POINTS)}
          data-met={points >= DAILY_GOAL_POINTS ? 'true' : 'false'}
        >
          <span className="learn-activity-goal-bar"><span style={{ width: `${goalShare * 100}%` }} /></span>
          <span className="learn-activity-goal-text">{`${points} / ${DAILY_GOAL_POINTS}`}</span>
        </span>
        <span className="learn-activity-streak" title={`Longest: ${streak.longest} day${streak.longest === 1 ? '' : 's'}`}>
          <Flame size={14} aria-hidden="true" />
          {`${streak.current} day${streak.current === 1 ? '' : 's'}`}
        </span>
      </header>
      {collapsed ? null : (
        <>
          {/* The scroller and the control are separate elements: WebKit sends no click for a tap
              on a scroll container's own background, so the gaps between squares must belong to
              the grid inside it. */}
          <div className="learn-activity-scroll" ref={scrollRef}>
            <div
              className="learn-activity-grid"
              role="grid"
              aria-label="Activity over the last year"
              aria-activedescendant={cellId(selectedKey)}
              tabIndex={0}
              onClick={selectAt}
              onKeyDown={moveSelection}
            >
              {columns.map((column) => (
                <div key={column[0]?.date} className="learn-activity-col" role="row">
                  {column.map((cell) => (
                    <div
                      key={cell.date}
                      id={cellId(cell.date)}
                      role="gridcell"
                      className="learn-activity-cell"
                      data-date={cell.date}
                      data-level={cell.level}
                      data-future={cell.future ? 'true' : undefined}
                      data-today={cell.date === todayKey ? 'true' : undefined}
                      aria-selected={cell.date === selectedKey}
                      aria-label={`${prettyDate(cell.date)}: ${cell.points} points`}
                      title={cell.future ? undefined : `${prettyDate(cell.date)}: ${cell.points} points`}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
          <p className="learn-activity-detail" aria-live="polite">
            <strong>{selectedKey === todayKey ? 'Today' : prettyDate(selectedKey)}</strong>
            {`: ${daySummary(selectedCounts)}`}
          </p>
          <p className="learn-activity-note">
            {`Longest streak ${streak.longest} day${streak.longest === 1 ? '' : 's'}. `}
            {streak.restUsedRecently ? 'Rest day used this week.' : 'One rest day a week keeps your streak.'}
          </p>
        </>
      )}
    </section>
  )
}
