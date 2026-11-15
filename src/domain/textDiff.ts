import { markdownTextLines } from './markdownLineEndings'
type DiffOp = {
  kind: 'same' | 'add' | 'remove'
  value: string
}

function splitLines(text: string) {
  if (text.length === 0) return []
  return markdownTextLines(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'))
}

/** Entry `col` of row `row` of the table; the table is (rows + 1) by (cols + 1), so a read is always in range. */
function cell(table: readonly (readonly number[])[], row: number, col: number): number {
  return table[row]?.[col] ?? 0
}

function lineDiff(leftLines: string[], rightLines: string[]): DiffOp[] {
  const rows = leftLines.length
  const cols = rightLines.length
  const lcs = Array.from({ length: rows + 1 }, () => Array<number>(cols + 1).fill(0))

  for (let row = rows - 1; row >= 0; row -= 1) {
    const lcsRow = lcs[row]
    if (!lcsRow) continue
    for (let col = cols - 1; col >= 0; col -= 1) {
      lcsRow[col] = leftLines[row] === rightLines[col]
        ? cell(lcs, row + 1, col + 1) + 1
        : Math.max(cell(lcs, row + 1, col), cell(lcs, row, col + 1))
    }
  }

  const ops: DiffOp[] = []
  let row = 0
  let col = 0
  while (row < rows && col < cols) {
    const left = leftLines[row] ?? ''
    const right = rightLines[col] ?? ''
    if (left === right) {
      ops.push({ kind: 'same', value: left })
      row += 1
      col += 1
    } else if (cell(lcs, row + 1, col) >= cell(lcs, row, col + 1)) {
      ops.push({ kind: 'remove', value: left })
      row += 1
    } else {
      ops.push({ kind: 'add', value: right })
      col += 1
    }
  }
  while (row < rows) {
    ops.push({ kind: 'remove', value: leftLines[row] ?? '' })
    row += 1
  }
  while (col < cols) {
    ops.push({ kind: 'add', value: rightLines[col] ?? '' })
    col += 1
  }
  return ops
}

export function buildUnifiedTextDiff(leftText: string, rightText: string) {
  if (leftText === rightText) return 'No changes.'

  const ops = lineDiff(splitLines(leftText), splitLines(rightText))
  return ops.map((op) => {
    if (op.kind === 'add') return `+ ${op.value}`
    if (op.kind === 'remove') return `- ${op.value}`
    return `  ${op.value}`
  }).join('\n')
}

export type SideBySideRow = {
  /** `same` shows the line on both sides; `change` pairs a removed line (left) with an added one (right), either side may be empty. */
  kind: 'same' | 'change'
  left: string | undefined
  right: string | undefined
}

/** The line diff of two texts as rows for a side-by-side view: a run of removed lines is paired with the run of added lines after it. */
export function buildSideBySideDiff(leftText: string, rightText: string): SideBySideRow[] {
  const ops = lineDiff(splitLines(leftText), splitLines(rightText))
  const rows: SideBySideRow[] = []
  for (let index = 0; index < ops.length;) {
    const op = ops[index]
    if (!op) break
    if (op.kind === 'same') {
      rows.push({ kind: 'same', left: op.value, right: op.value })
      index += 1
      continue
    }
    const removed: string[] = []
    const added: string[] = []
    for (let current = ops[index]; current && current.kind !== 'same'; current = ops[index]) {
      if (current.kind === 'remove') removed.push(current.value)
      else added.push(current.value)
      index += 1
    }
    for (let row = 0; row < Math.max(removed.length, added.length); row += 1) {
      rows.push({ kind: 'change', left: removed[row], right: added[row] })
    }
  }
  return rows
}
