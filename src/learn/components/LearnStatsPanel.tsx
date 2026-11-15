import type { ReactNode } from 'react'
import { queryReadModelListRows } from '../../app/readModelListRows'
import { useReadModelView } from '../../app/readModel/hooks'
import { dueForecast, retentionPercent, stabilityDistribution } from '../../domain/learnStats'
import { heatmapColumns } from '../activity/activityLog'
import { useLearnActivity } from '../activity/useLearnActivity'

/** Stats tab: a learnday heatmap, true retention against 0.90, a 30-day due forecast, and stability bands. */
export function LearnStatsPanel(): ReactNode {
  const readModel = useReadModelView()
  const activity = useLearnActivity(readModel)
  const cards = queryReadModelListRows(readModel, { kind: 'card', filters: { archive: 'active' }, limit: 2000 }).rows
  const columns = heatmapColumns(activity.byDate, activity.todayKey, 20)
  let answers = 0
  let correct = 0
  for (const counts of activity.byDate.values()) {
    answers += counts.answers
    correct += counts.correct
  }
  const retention = retentionPercent(correct, answers)
  const forecast = dueForecast(cards, activity.todayKey)
  const busy = forecast.filter((day) => day.count > 0)
  return (
    <div className="learn-stats" aria-label="Stats">
      <p>
        {retention.actual == null
          ? `True retention: no answers yet (target ${retention.targetPercent}%)`
          : `True retention: ${retention.actual}% (target ${retention.targetPercent}%)`}
      </p>
      <div className="learn-stats-heatmap" aria-label="Reviews per day">
        {columns.map((column) => (
          <div key={column[0]?.date ?? 'week'}>
            {column.map((cell) => <span key={cell.date} title={`${cell.date}: ${cell.points}`} data-level={cell.level} />)}
          </div>
        ))}
      </div>
      <p>30-day due forecast</p>
      {busy.length === 0 ? <p>Nothing due in the next 30 days.</p> : (
        <ul>
          {busy.slice(0, 8).map((day) => <li key={day.date}>{`${day.date}: ${day.count}`}</li>)}
        </ul>
      )}
      <p>Stability</p>
      <ul>
        {stabilityDistribution(cards).map((band) => <li key={band.label}>{`${band.label}: ${band.count}`}</li>)}
      </ul>
    </div>
  )
}
