

// Dedicated categorical palette (theme.css --chart-1…8, finding 5) — the
// semantic status tokens this used to borrow (--warning, --overdue, …)
// repeat hues and are literally identical in dark mode for some pairs.
const seriesColorTokens = [
  '--chart-1',
  '--chart-2',
  '--chart-3',
  '--chart-4',
  '--chart-5',
  '--chart-6',
  '--chart-7',
  '--chart-8',
] as const

export function poutineViewSeriesColor(index: number): string {
  return `var(${seriesColorTokens[index % seriesColorTokens.length]})`
}

export function truncateChartLabel(label: string, maxLength = 12): string {
  if (label.length <= maxLength) return label
  return `${label.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
}
