import CoreGraphics
import Foundation
import Testing
@testable import PoutineMobileCore

// P1 grid editor: prefix-sum cell lookup must pick exactly the cell the old
// O(rows · columns) scan picked (largest intersection, first wins on ties).

/// The pre-P1 `recognitionTargetForStrokeBounds` scan, verbatim.
private func bruteForceBestCell(bounds: CGRect, rows: [DigitalPaperRow], layout: PaperTableLayout, excluding: Set<DigitalPaperCellKey>) -> (rowId: String, cellKey: DigitalPaperCellKey)? {
  let strokeBounds = bounds.insetBy(dx: -2, dy: -2)
  guard !strokeBounds.isEmpty, !strokeBounds.isNull else { return nil }
  var bestTarget: (rowId: String, cellKey: DigitalPaperCellKey)?
  var bestArea: CGFloat = 0
  var rowY: CGFloat = 0
  for row in rows {
    let rowHeight = CGFloat(row.height)
    defer { rowY += rowHeight }
    var columnX: CGFloat = 0
    for column in layout.columns {
      let columnWidth = CGFloat(column.width)
      defer { columnX += columnWidth }
      guard let cellKey = layout.cellKey(for: column.key), !excluding.contains(cellKey) else { continue }
      let intersection = strokeBounds.intersection(CGRect(x: columnX, y: rowY, width: columnWidth, height: rowHeight))
      guard !intersection.isNull, !intersection.isEmpty else { continue }
      let area = intersection.width * intersection.height
      if area > bestArea {
        bestArea = area
        bestTarget = (row.id, cellKey)
      }
    }
  }
  return bestTarget
}

private struct Lcg {
  var seed: UInt64
  mutating func next() -> Double {
    seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
    return Double(seed >> 11) / Double(1 << 53)
  }
}

@Test func tableGeometryBestCellMatchesTheFullScan() {
  var random = Lcg(seed: 7)
  let excluded: Set<DigitalPaperCellKey> = [.rowType, .create]
  for trial in 0..<40 {
    let rows = (0..<(1 + trial * 5)).map { DigitalPaperRow(id: "row_\($0)", type: .task, height: 60 + (random.next() * 140).rounded()) }
    let layout = PaperTableLayout(columns: PaperTableLayout.defaultColumns.map { $0.resizing(to: $0.width + (random.next() * 80).rounded()) })
    let geometry = DigitalPaperTableGeometry(rows: rows, tableLayout: layout)
    let totalHeight = rows.reduce(0) { $0 + $1.height }
    for _ in 0..<60 {
      let bounds = CGRect(
        x: random.next() * (layout.totalWidth + 100) - 50,
        y: random.next() * (totalHeight + 200) - 100,
        width: random.next() * 300,
        height: random.next() * 250
      )
      let expected = bruteForceBestCell(bounds: bounds, rows: rows, layout: layout, excluding: excluded)
      let actual = geometry.bestCell(forStrokeBounds: bounds, excluding: excluded)
      #expect(actual.map { rows[$0.rowIndex].id } == expected?.rowId)
      #expect(actual?.cellKey == expected?.cellKey)
    }
  }
}

@Test func tableGeometryBestCellBreaksTiesLikeTheScan() {
  // A stroke centred on the boundary of two equal rows: the first row wins.
  let rows = [DigitalPaperRow(id: "a", type: .task, height: 100), DigitalPaperRow(id: "b", type: .task, height: 100)]
  let geometry = DigitalPaperTableGeometry(rows: rows, tableLayout: PaperTableLayout())
  let bounds = CGRect(x: 200, y: 80, width: 20, height: 40)
  let hit = geometry.bestCell(forStrokeBounds: bounds, excluding: [])
  #expect(hit?.rowIndex == 0)
  #expect(hit?.cellKey == bruteForceBestCell(bounds: bounds, rows: rows, layout: PaperTableLayout(), excluding: [])?.cellKey)
}

@Test func tableGeometryCellRectIsThePrefixSum() {
  let rows = [DigitalPaperRow(id: "a", type: .task, height: 90), DigitalPaperRow(id: "b", type: .task, height: 150), DigitalPaperRow(id: "c", type: .task, height: 70)]
  let layout = PaperTableLayout()
  let geometry = DigitalPaperTableGeometry(rows: rows, tableLayout: layout)
  let rect = geometry.cellRect(rowId: "b", cellKey: .assignee)
  #expect(rect == CGRect(x: 87 + 480, y: 90, width: 161, height: 150))
  #expect(geometry.rowIndex(id: "c") == 2)
  #expect(geometry.cellRect(rowId: "missing", cellKey: .title) == nil)
  #expect(geometry.rowIndex(containingY: 95) == 1)
  #expect(geometry.rowIndex(containingY: 90) == 0) // the scan's `y <= end` rule
  #expect(geometry.rowIndex(containingY: 5000) == 2) // past the end → last row
}

@Test func tableGeometryLookupStaysFastOnALongPage() {
  let rows = (0..<400).map { DigitalPaperRow(id: "row_\($0)", type: .task, height: 120) }
  let geometry = DigitalPaperTableGeometry(rows: rows, tableLayout: PaperTableLayout())
  var random = Lcg(seed: 3)
  let bounds = (0..<2000).map { _ in CGRect(x: random.next() * 900, y: random.next() * 48000, width: 40, height: 30) }
  let fast = digitalPageMedianMilliseconds(iterations: 5) {
    for rect in bounds { _ = geometry.bestCell(forStrokeBounds: rect, excluding: [.rowType, .create]) }
  }
  let slow = digitalPageMedianMilliseconds(iterations: 3) {
    for rect in bounds { _ = bruteForceBestCell(bounds: rect, rows: rows, layout: PaperTableLayout(), excluding: [.rowType, .create]) }
  }
  #expect(fast * 5 < slow, "prefix-sum lookup \(fast) ms vs full scan \(slow) ms for 2k strokes × 400 rows")
}
