import type { PaperInkDocument } from '../domain/types'

export const paperInkHeaderHeight = 96

export function paperInkStrokeCount(document: PaperInkDocument) {
  return [
    ...document.headerCells,
    ...document.rows.flatMap((row) => row.cells),
  ].reduce((sum, cell) => sum + cell.strokes.length, (document.strokes ?? []).length)
}

export function paperInkDocumentSize(document: PaperInkDocument) {
  if (document.layout === 'freeform') {
    let maxX = 0
    let maxY = 0
    for (const stroke of document.strokes ?? []) {
      for (const point of stroke.points) {
        if (point.x > maxX) maxX = point.x
        if (point.y > maxY) maxY = point.y
      }
    }
    return {
      width: Math.max(920, maxX + 80),
      height: Math.max(600, maxY + 80),
    }
  }
  const tableWidth = document.tableLayout?.columns.reduce((sum, column) => sum + column.width, 0) ?? 920
  const rowHeight = document.rows.reduce((max, row) => Math.max(max, row.endOffset || row.startOffset + row.height), 0)
  return {
    width: Math.max(tableWidth, 1),
    height: Math.max(paperInkHeaderHeight + rowHeight, paperInkHeaderHeight + 160),
  }
}
