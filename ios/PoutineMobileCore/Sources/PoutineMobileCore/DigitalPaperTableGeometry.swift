import CoreGraphics
import Foundation

/// Prefix-sum geometry of the grid paper table (P1): row and column offsets
/// computed once per layout, so mapping a stroke to its cell is a binary
/// search plus a walk over the few rows/columns its bounds overlap, instead
/// of the O(rows · columns) scan per stroke the grid editor did.
public struct DigitalPaperTableGeometry: Sendable {
  public let rowIds: [String]
  /// `rowOffsets[i]` is row i's top; `rowOffsets[rows]` the table's bottom.
  public let rowOffsets: [Double]
  public let rowHeights: [Double]
  public let columnCellKeys: [DigitalPaperCellKey?]
  /// `columnOffsets[j]` is column j's left edge; the last entry is the width.
  public let columnOffsets: [Double]
  public let columnWidths: [Double]
  private let rowIndexById: [String: Int]

  public init(rows: [DigitalPaperRow], tableLayout: PaperTableLayout) {
    rowIds = rows.map(\.id)
    rowHeights = rows.map(\.height)
    rowOffsets = Self.prefixSums(rowHeights)
    columnCellKeys = tableLayout.columns.map { tableLayout.cellKey(for: $0.key) }
    columnWidths = tableLayout.columns.map(\.width)
    columnOffsets = Self.prefixSums(columnWidths)
    rowIndexById = Dictionary(rows.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
  }

  /// Running sums in the same order and float operations as the scan's
  /// `offset += size`, so boundaries compare identically.
  private static func prefixSums(_ sizes: [Double]) -> [Double] {
    var sums: [Double] = [0]
    sums.reserveCapacity(sizes.count + 1)
    var offset = CGFloat(0)
    for size in sizes {
      offset += CGFloat(size)
      sums.append(Double(offset))
    }
    return sums
  }

  public var rowCount: Int { rowIds.count }

  public func rowIndex(id: String) -> Int? {
    rowIndexById[id]
  }

  /// First index whose running end (`offsets[i + 1]`) is > `value`
  /// (`strict`) or ≥ `value`; `count` when none.
  private static func firstEnd(in offsets: [Double], after value: Double, strict: Bool) -> Int {
    var low = 0
    var high = offsets.count - 1
    while low < high {
      let middle = (low + high) / 2
      let end = offsets[middle + 1]
      if strict ? end > value : end >= value {
        high = middle
      } else {
        low = middle + 1
      }
    }
    return low
  }

  /// The row a midpoint at `y` belongs to: the first row whose bottom is at
  /// or below `y` (the grid editor's `y <= offset` rule), else the last row.
  public func rowIndex(containingY y: Double) -> Int? {
    guard rowCount > 0 else { return nil }
    return min(Self.firstEnd(in: rowOffsets, after: y, strict: false), rowCount - 1)
  }

  public func cellRect(rowId: String, cellKey: DigitalPaperCellKey) -> CGRect? {
    guard let row = rowIndex(id: rowId),
          let column = columnCellKeys.firstIndex(where: { $0 == cellKey }) else { return nil }
    return CGRect(
      x: columnOffsets[column],
      y: rowOffsets[row],
      width: columnWidths[column],
      height: rowHeights[row]
    )
  }

  /// The cell a stroke with `bounds` belongs to: largest intersection with
  /// the stroke bounds outset by 2 pt, first cell (row-major) winning ties —
  /// exactly the grid editor's full scan, visiting only overlapped cells.
  public func bestCell(forStrokeBounds bounds: CGRect, excluding: Set<DigitalPaperCellKey>) -> (rowIndex: Int, cellKey: DigitalPaperCellKey)? {
    let strokeBounds = bounds.insetBy(dx: -2, dy: -2)
    guard !strokeBounds.isEmpty, !strokeBounds.isNull, rowCount > 0, !columnCellKeys.isEmpty else { return nil }
    let firstRow = Self.firstEnd(in: rowOffsets, after: Double(strokeBounds.minY), strict: true)
    let firstColumn = Self.firstEnd(in: columnOffsets, after: Double(strokeBounds.minX), strict: true)
    var best: (rowIndex: Int, cellKey: DigitalPaperCellKey)?
    var bestArea: CGFloat = 0
    var row = firstRow
    while row < rowCount, CGFloat(rowOffsets[row]) < strokeBounds.maxY {
      let rowRect = (y: CGFloat(rowOffsets[row]), height: CGFloat(rowHeights[row]))
      var column = firstColumn
      while column < columnCellKeys.count, CGFloat(columnOffsets[column]) < strokeBounds.maxX {
        defer { column += 1 }
        guard let cellKey = columnCellKeys[column], !excluding.contains(cellKey) else { continue }
        let cellRect = CGRect(
          x: CGFloat(columnOffsets[column]),
          y: rowRect.y,
          width: CGFloat(columnWidths[column]),
          height: rowRect.height
        )
        let intersection = strokeBounds.intersection(cellRect)
        guard !intersection.isNull, !intersection.isEmpty else { continue }
        let area = intersection.width * intersection.height
        if area > bestArea {
          bestArea = area
          best = (row, cellKey)
        }
      }
      row += 1
    }
    return best
  }
}
