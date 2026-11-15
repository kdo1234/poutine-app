import { markdownTableText } from './markdownTables'
import { parsePoutineViewBlock, type PoutineViewRollup, type PoutineViewSpec } from './poutineViewBlock'
import { poutineViewNumberText, type PoutineViewChartPoint, type PoutineViewRollupResult, type PoutineViewRow } from './poutineViewRollups'
import { toPortableMarkdown } from './objectReferenceLinks'
import { viewCellLinks, viewColumnLabel, viewCountText, viewEmptyText, viewGroupHeaders, viewSumText } from './viewCellLink'
import { markdownTextLines } from './markdownLineEndings'

/** Live rows for one view block. The share path fills this from the read-model query the block renders. */
export type PortableViewSnapshot = {
  rows: readonly PoutineViewRow[]
  totalCount: number
  rollups: readonly PoutineViewRollupResult[]
  chartSeries: readonly PoutineViewChartPoint[] | null
  error: string
  loading?: boolean
}

function fenceAt(line: string): { marker: string; info: string } | null {
  const stripped = line.replace(/\r$/u, '')
  const head = /^( {0,3})(`{3,}|~{3,})/u.exec(stripped)
  const rest = head ? stripped.slice(head[0].length) : ''
  if (!head || /[\n\r\u2028\u2029]/u.test(rest)) return null
  return { marker: head[2] ?? '', info: rest.trim() }
}

function fenceCloses(line: string, marker: string) {
  const fence = fenceAt(line)
  return Boolean(fence && fence.info === '' && fence.marker[0] === marker[0] && fence.marker.length >= marker.length)
}

function viewCellPlainText(kind: string, column: string, row: PoutineViewRow) {
  return viewCellLinks(kind, column, row).map((link) => link.text).filter((text) => text !== '').join(', ')
}

function rollupPlainText(kind: string, rollups: readonly PoutineViewRollupResult[]): string[] {
  const lines: string[] = []
  for (const rollup of rollups) {
    if (rollup.op === 'count') {
      lines.push(`Count: ${poutineViewNumberText(rollup.value)}`)
      continue
    }
    if (rollup.op === 'sum') {
      lines.push(viewSumText(kind, rollup.field, rollup.value, rollup.skipped))
      continue
    }
    lines.push(markdownTableText(
      viewGroupHeaders(kind, rollup.field, rollup.sum),
      rollup.groups.map((group) => [group.label, poutineViewNumberText(group.value)]),
    ))
  }
  return lines
}

function plainTextViewTable(spec: PoutineViewSpec, result: PortableViewSnapshot | undefined): string {
  const lines: string[] = []
  if (spec.title) lines.push(spec.title)
  if (result?.error) {
    lines.push(result.error)
    return lines.join('\n')
  }
  if (spec.view === 'table') {
    lines.push(markdownTableText(
      spec.columns.map((column) => viewColumnLabel(spec.kind, column)),
      (result?.rows ?? []).map((row) => spec.columns.map((column) => viewCellPlainText(spec.kind, column, row))),
    ))
  } else {
    const group = spec.rollups.find((rollup): rollup is Extract<PoutineViewRollup, { op: 'group-by' }> => rollup.op === 'group-by')
    lines.push(markdownTableText(
      viewGroupHeaders(spec.kind, group?.field, group?.sum),
      (result?.chartSeries ?? []).map((point) => [point.label, poutineViewNumberText(point.value)]),
    ))
  }
  if (!result) return lines.join('\n')
  if (result.loading) {
    lines.push('Loading…')
    return lines.join('\n')
  }
  if (spec.view === 'table') lines.push(...rollupPlainText(spec.kind, result.rollups))
  const points = spec.view === 'table' ? result.rows.length : (result.chartSeries?.length ?? 0)
  if (points === 0) lines.push(viewEmptyText(spec.kind))
  lines.push(viewCountText(spec.kind, result.rows.length, result.totalCount))
  return lines.join('\n')
}

/** A closed `poutine-view` fence becomes a plain-text table. Any other fence is left alone. */
function replacePoutineViewBlocks(body: string, rowsForView: (spec: PoutineViewSpec) => PortableViewSnapshot | undefined): string {
  const lines = markdownTextLines(body)
  const out: string[] = []
  let index = 0
  while (index < lines.length) {
    const fence = fenceAt(lines[index] ?? '')
    if (!fence) {
      out.push(lines[index] ?? '')
      index += 1
      continue
    }
    let closeAt = -1
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      if (fenceCloses(lines[cursor] ?? '', fence.marker)) {
        closeAt = cursor
        break
      }
    }
    if (closeAt < 0) {
      for (let cursor = index; cursor < lines.length; cursor += 1) out.push(lines[cursor] ?? '')
      break
    }
    if (fence.info !== 'poutine-view') {
      for (let cursor = index; cursor <= closeAt; cursor += 1) out.push(lines[cursor] ?? '')
      index = closeAt + 1
      continue
    }
    const yaml = lines.slice(index + 1, closeAt).map((line) => line.replace(/\r$/u, '')).join('\n')
    const parsed = parsePoutineViewBlock(yaml)
    out.push(parsed.ok ? plainTextViewTable(parsed.spec, rowsForView(parsed.spec)) : ['Invalid view block', ...parsed.errors].join('\n'))
    index = closeAt + 1
  }
  return out.join('\n')
}


/**
 * Share/export text (X14, NF14). A closed poutine-view block becomes a plain-text
 * table (live rows when the caller supplies them), then object links become titles.
 * The link codec stays in objectReferenceLinks.ts so this parser is not pulled into
 * the device index.
 */
export function portableNoteMarkdown(
  body: string,
  titleForId: (id: string) => string | undefined = () => undefined,
  rowsForView: (spec: PoutineViewSpec) => PortableViewSnapshot | undefined = () => undefined,
): string {
  return toPortableMarkdown(replacePoutineViewBlocks(body, rowsForView), titleForId)
}
