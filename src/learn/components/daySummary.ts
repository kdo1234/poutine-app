import { type DayCounts } from '../activity/activityLog'

/** "4 pages · 18 answers (15 right) · 2 solved", or "No activity". */
export function daySummary(counts: DayCounts): string {
  const parts: string[] = []
  if (counts.pages) parts.push(`${counts.pages} page${counts.pages === 1 ? '' : 's'}`)
  if (counts.answers) parts.push(`${counts.answers} answer${counts.answers === 1 ? '' : 's'} (${counts.correct} right)`)
  if (counts.solved) parts.push(`${counts.solved} solved`)
  return parts.length > 0 ? parts.join(' · ') : 'No activity'
}
