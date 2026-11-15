import { markdownTextLineStarts, markdownTextLines } from './markdownLineEndings'
/**
 * GFM pipe tables in a note's markdown (N1: tables are editable on iPhone and
 * iPad). The rich editor edits cell text in place; this module owns the
 * structural operations the keyboard toolbar offers — insert a table and
 * add/remove a row or column — as source rewrites of one table, so nothing
 * outside that table changes. Cells keep their source text (escapes, inline
 * code, links) byte-for-byte; only the edited table is re-emitted, in the
 * compact `| a | b |` form.
 */

type MarkdownTableAlign = 'left' | 'right' | 'center' | null

export type MarkdownTable = {
  /** Source offsets of the table (first character of the header row to the end of the last row, without its line ending). */
  start: number
  end: number
  /** Header row first, then body rows; every row has `align.length` cells. */
  rows: string[][]
  align: MarkdownTableAlign[]
}

const fencePattern = /^ {0,3}(`{3,}|~{3,})/u
const delimiterCellPattern = /^\s*(:?)-+(:?)\s*$/u

/** Splits a table row into trimmed cell sources on unescaped pipes (GFM: a pipe inside a code span still splits unless escaped). */
function splitRow(line: string): string[] | null {
  let text = line.trim()
  if (!text.includes('|')) return null
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\' && index + 1 < text.length) {
      current += char + text[index + 1]
      index += 1
      continue
    }
    if (char === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  cells.push(current.trim())
  return cells
}

function delimiterAlign(line: string): MarkdownTableAlign[] | null {
  const cells = splitRow(line)
  if (!cells || cells.length === 0) return null
  const align: MarkdownTableAlign[] = []
  for (const cell of cells) {
    const match = delimiterCellPattern.exec(cell)
    if (!match) return null
    align.push(match[1] && match[2] ? 'center' : match[1] ? 'left' : match[2] ? 'right' : null)
  }
  return align
}

function normalizedRow(cells: string[], width: number) {
  return Array.from({ length: width }, (_, index) => cells[index] ?? '')
}

/** Every GFM table outside fenced code, in document order. */
export function markdownTables(markdown: string): MarkdownTable[] {
  const spans = markdownTextLineStarts(markdown)
  const lines = spans.map((span) => span.line)
  const offsets = spans.map((span) => span.start)
  const lineText = (index: number) => (lines[index] ?? '').replace(/\r$/u, '')
  const tables: MarkdownTable[] = []
  let fence: string | null = null
  for (let index = 0, step = 1; index < lines.length; index += step, step = 1) {
    const line = lineText(index)
    const fenceMatch = fencePattern.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? ''
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null
      continue
    }
    if (fence || index + 1 >= lines.length) continue
    const header = splitRow(line)
    const align = header ? delimiterAlign(lineText(index + 1)) : null
    if (!header || !align || header.length !== align.length) continue
    const rows = [normalizedRow(header, align.length)]
    let last = index + 1
    for (let body = index + 2; body < lines.length; body += 1) {
      const text = lineText(body)
      if (!text.trim() || fencePattern.test(text)) break
      const cells = splitRow(text)
      if (!cells) break
      rows.push(normalizedRow(cells, align.length))
      last = body
    }
    tables.push({ start: offsets[index] ?? 0, end: (offsets[last] ?? 0) + lineText(last).length, rows, align })
    step += last - index
  }
  return tables
}

function delimiterCell(align: MarkdownTableAlign) {
  if (align === 'left') return ':---'
  if (align === 'right') return '---:'
  if (align === 'center') return ':---:'
  return '---'
}

function rowMarkdown(cells: readonly string[]) {
  return `| ${cells.join(' | ')} |`
}

function tableMarkdown(rows: readonly string[][], align: readonly MarkdownTableAlign[]) {
  const [header = [], ...body] = rows
  return [rowMarkdown(header), rowMarkdown(align.map(delimiterCell)), ...body.map(rowMarkdown)].join('\n')
}

function escapeMarkdownTableCell(value: string) {
  return value.replace(/\\/gu, '\\\\').replace(/\|/gu, '\\|').replace(/\r?\n/gu, ' ')
}

/** A compact GFM table. A pipe or a line break in a cell stays inside that cell. */
export function markdownTableText(header: readonly string[], body: readonly (readonly string[])[]): string {
  const width = header.length
  if (width === 0) return ''
  const cells = (row: readonly string[]) => Array.from({ length: width }, (_, index) => escapeMarkdownTableCell(row[index] ?? ''))
  return tableMarkdown([cells(header), ...body.map(cells)], Array.from({ length: width }, () => null))
}

/**
 * Rewrites every table into the compact `| a | b |` form. Cell text and
 * alignment colons stay; only the pipe padding changes. Text outside tables
 * is copied through. Already-compact tables come back unchanged.
 */
export function compactMarkdownTables(markdown: string): string {
  const tables = markdownTables(markdown)
  let next = markdown
  for (let index = tables.length - 1; index >= 0; index -= 1) {
    const table = tables[index]
    if (!table) continue
    next = `${next.slice(0, table.start)}${tableMarkdown(table.rows, table.align)}${next.slice(table.end)}`
  }
  return next
}

/** An empty `columns` × `rows` table (the header counts as a row). */
export function emptyMarkdownTable(columns = 2, rows = 2): string {
  const width = Math.max(1, columns)
  const empty = () => Array.from({ length: width }, () => '')
  return tableMarkdown(Array.from({ length: Math.max(1, rows) }, empty), Array.from({ length: width }, () => null))
}

function rewriteTable(markdown: string, tableIndex: number, edit: (table: MarkdownTable) => { rows: string[][]; align: MarkdownTableAlign[] } | null) {
  const table = markdownTables(markdown)[tableIndex]
  if (!table) return markdown
  const next = edit(table)
  if (!next) return markdown
  return `${markdown.slice(0, table.start)}${tableMarkdown(next.rows, next.align)}${markdown.slice(table.end)}`
}

/** Adds an empty body row after `afterRow` (0 = header, so 0 inserts the first body row). */
export function addMarkdownTableRow(markdown: string, tableIndex: number, afterRow: number): string {
  return rewriteTable(markdown, tableIndex, (table) => {
    const at = Math.min(Math.max(afterRow, 0), table.rows.length - 1) + 1
    const rows = [...table.rows]
    rows.splice(at, 0, table.align.map(() => ''))
    return { rows, align: table.align }
  })
}

/** Removes body row `row`; the header row (0) stays. */
export function removeMarkdownTableRow(markdown: string, tableIndex: number, row: number): string {
  return rewriteTable(markdown, tableIndex, (table) => {
    if (row <= 0 || row >= table.rows.length) return null
    return { rows: table.rows.filter((_, index) => index !== row), align: table.align }
  })
}

/** Adds an empty, unaligned column after `afterColumn`. */
export function addMarkdownTableColumn(markdown: string, tableIndex: number, afterColumn: number): string {
  return rewriteTable(markdown, tableIndex, (table) => {
    const at = Math.min(Math.max(afterColumn, 0), table.align.length - 1) + 1
    const insert = <T,>(values: readonly T[], value: T) => [...values.slice(0, at), value, ...values.slice(at)]
    return { rows: table.rows.map((row) => insert(row, '')), align: insert(table.align, null) }
  })
}

/** Removes column `column`; a table keeps at least one column. */
export function removeMarkdownTableColumn(markdown: string, tableIndex: number, column: number): string {
  return rewriteTable(markdown, tableIndex, (table) => {
    if (table.align.length <= 1 || column < 0 || column >= table.align.length) return null
    return {
      rows: table.rows.map((row) => row.filter((_, index) => index !== column)),
      align: table.align.filter((_, index) => index !== column),
    }
  })
}

/**
 * How the note already writes its tables: `'aligned'` when every row of the
 * first table has the same width (pipes line up), `'compact'` otherwise.
 * The editor serializes tables in that style so editing one cell never
 * re-pads the whole table.
 */
function columnWidths(rows: readonly string[][], align: readonly MarkdownTableAlign[]) {
  return align.map((cellAlign, column) => {
    const delimiter = delimiterCell(cellAlign).length
    const cells = rows.map((row) => (row[column] ?? '').length)
    return Math.max(delimiter, ...cells)
  })
}

function padCell(cell: string, width: number) {
  return cell + ' '.repeat(Math.max(0, width - cell.length))
}

function alignedTableMarkdown(rows: readonly string[][], align: readonly MarkdownTableAlign[]) {
  const widths = columnWidths(rows, align)
  const line = (cells: readonly string[]) => `| ${cells.map((cell, index) => padCell(cell, widths[index] ?? cell.length)).join(' | ')} |`
  return [line(rows[0] ?? []), line(align.map(delimiterCell)), ...rows.slice(1).map(line)].join('\n')
}

function sameTable(left: MarkdownTable, right: MarkdownTable) {
  if (left.align.length !== right.align.length || left.rows.length !== right.rows.length) return false
  if (left.align.some((cell, index) => cell !== right.align[index])) return false
  return left.rows.every((row, rowIndex) => row.length === right.rows[rowIndex]?.length && row.every((cell, index) => cell === right.rows[rowIndex]?.[index]))
}

/**
 * Keeps each unchanged table's exact previous markdown. A table whose cells changed
 * is written in that table's own previous style, so one compact table does not
 * re-pad a later aligned table (and the reverse).
 */
export function preserveMarkdownTables(exported: string, previous: string): string {
  const nextTables = markdownTables(exported)
  if (nextTables.length === 0) return exported
  const previousTables = markdownTables(previous)
  // One pass over the tables, building the output from parts: linear in the note's size
  // (rebuilding the whole string per table was quadratic, PF7).
  const parts: string[] = []
  let cursor = 0
  for (const [index, next] of nextTables.entries()) {
    const prior = previousTables[index]
    if (!prior) continue
    const priorMarkdown = previous.slice(prior.start, prior.end)
    const replacement = sameTable(next, prior)
      ? priorMarkdown
      : markdownTableStyle(priorMarkdown) === 'aligned' ? alignedTableMarkdown(next.rows, next.align) : tableMarkdown(next.rows, next.align)
    parts.push(exported.slice(cursor, next.start), replacement)
    cursor = next.end
  }
  if (cursor === 0) return exported
  parts.push(exported.slice(cursor))
  return parts.join('')
}

export function markdownTableStyle(markdown: string): 'aligned' | 'compact' | undefined {
  const table = markdownTables(markdown)[0]
  if (!table) return undefined
  const widths = markdownTextLines(markdown.slice(table.start, table.end)).map((line) => line.replace(/\r$/u, '').trimEnd().length)
  return widths.every((width) => width === widths[0]) ? 'aligned' : 'compact'
}
