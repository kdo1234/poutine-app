/**
 * The text alternative of a line chart (A11-7), generated from what it draws so no pack has to
 * hand-write one: the series names, the x and y ranges of the data, and the labelled points and
 * arrows. LineViz renders it as the figure's visually hidden caption.
 */
export type LineVizSummaryInput = {
  fn?: string
  seriesLabels: readonly string[]
  barLabels: readonly string[]
  xRange: readonly [number, number]
  yRange: readonly [number, number]
  points: ReadonlyArray<{ x: number; y: number; label?: string }>
  arrows: ReadonlyArray<{ from: readonly [number, number]; to: readonly [number, number]; label?: string }>
  axes?: { x?: string; y?: string }
}

const number = (value: number) => (Number.isFinite(value) ? Number(value.toFixed(2)).toString() : String(value))
const pair = ([x, y]: readonly [number, number]) => `(${number(x)}, ${number(y)})`

export function lineVizSummary(input: LineVizSummaryInput): string {
  const names = [...new Set([...input.seriesLabels, ...input.barLabels])]
  const parts = [
    input.fn ? `Plot of ${input.fn}` : `Line chart${names.length ? ` with ${names.length === 1 ? 'series' : `${names.length} series`}: ${names.join(', ')}` : ''}`,
    `${input.axes?.x ?? 'x'} from ${number(input.xRange[0])} to ${number(input.xRange[1])}`,
    `${input.axes?.y ?? 'y'} from ${number(input.yRange[0])} to ${number(input.yRange[1])}`,
  ]
  if (input.points.length) parts.push(`Points: ${input.points.map((point) => `${point.label ? `${point.label} ` : ''}${pair([point.x, point.y])}`).join('; ')}`)
  if (input.arrows.length) parts.push(`Arrows: ${input.arrows.map((arrow) => `${arrow.label ? `${arrow.label} ` : ''}from ${pair(arrow.from)} to ${pair(arrow.to)}`).join('; ')}`)
  return `${parts.join('. ')}.`
}
