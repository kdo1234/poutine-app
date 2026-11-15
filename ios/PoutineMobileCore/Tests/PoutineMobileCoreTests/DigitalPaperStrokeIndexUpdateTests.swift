import Foundation
import Testing
@testable import PoutineMobileCore

private func geometryItems(_ pairs: [(String, Double)]) -> [DigitalPaperGeometryItem] {
  pairs.map { DigitalPaperGeometryItem(id: $0.0, size: $0.1) }
}

@Test func strokeIndexUpdateIsUnchangedForIdenticalGeometry() {
  let columns = geometryItems([("title", 320), ("assignee", 160)])
  let rows = geometryItems([("row_a", 150), ("row_b", 190)])

  let update = digitalPageStrokeIndexUpdate(
    previousColumns: columns,
    nextColumns: columns,
    previousRows: rows,
    nextRows: rows
  )

  #expect(update == .unchanged)
}

@Test func strokeIndexUpdateRemapsFromTheTopOfTheFirstResizedRow() {
  let columns = geometryItems([("title", 320), ("assignee", 160)])
  let previousRows = geometryItems([("row_a", 150), ("row_b", 190), ("row_c", 200)])
  let nextRows = geometryItems([("row_a", 150), ("row_b", 240), ("row_c", 200)])

  let update = digitalPageStrokeIndexUpdate(
    previousColumns: columns,
    nextColumns: columns,
    previousRows: previousRows,
    nextRows: nextRows
  )

  // row_b starts at y = 150; nothing on the x axis changed.
  #expect(update == .remap(affectedXStart: .infinity, affectedYStart: 150))
}

@Test func strokeIndexUpdateRemapsFromTheLeftEdgeOfTheFirstResizedColumn() {
  let previousColumns = geometryItems([("title", 320), ("assignee", 160), ("dueDate", 120)])
  let nextColumns = geometryItems([("title", 320), ("assignee", 180), ("dueDate", 120)])
  let rows = geometryItems([("row_a", 150)])

  let update = digitalPageStrokeIndexUpdate(
    previousColumns: previousColumns,
    nextColumns: nextColumns,
    previousRows: rows,
    nextRows: rows
  )

  #expect(update == .remap(affectedXStart: 320, affectedYStart: .infinity))
}

@Test func strokeIndexUpdateReportsBothAxesWhenRowsAndColumnsResize() {
  let previousColumns = geometryItems([("title", 320), ("assignee", 160)])
  let nextColumns = geometryItems([("title", 300), ("assignee", 160)])
  let previousRows = geometryItems([("row_a", 150), ("row_b", 190)])
  let nextRows = geometryItems([("row_a", 175), ("row_b", 190)])

  let update = digitalPageStrokeIndexUpdate(
    previousColumns: previousColumns,
    nextColumns: nextColumns,
    previousRows: previousRows,
    nextRows: nextRows
  )

  // The first column and the first row changed — both offsets start at 0.
  #expect(update == .remap(affectedXStart: 0, affectedYStart: 0))
}

@Test func strokeIndexUpdateRebuildsWhenRowsAreAddedRemovedOrReordered() {
  let columns = geometryItems([("title", 320)])
  let rows = geometryItems([("row_a", 150), ("row_b", 190)])

  #expect(digitalPageStrokeIndexUpdate(
    previousColumns: columns,
    nextColumns: columns,
    previousRows: rows,
    nextRows: geometryItems([("row_a", 150), ("row_b", 190), ("row_c", 187)])
  ) == .rebuild)

  #expect(digitalPageStrokeIndexUpdate(
    previousColumns: columns,
    nextColumns: columns,
    previousRows: rows,
    nextRows: geometryItems([("row_b", 190), ("row_a", 150)])
  ) == .rebuild)

  #expect(digitalPageStrokeIndexUpdate(
    previousColumns: columns,
    nextColumns: columns,
    previousRows: rows,
    nextRows: geometryItems([("row_a", 150)])
  ) == .rebuild)
}

@Test func strokeIndexUpdateRebuildsWhenColumnsChangeStructurally() {
  let rows = geometryItems([("row_a", 150)])

  #expect(digitalPageStrokeIndexUpdate(
    previousColumns: geometryItems([("title", 320), ("assignee", 160)]),
    nextColumns: geometryItems([("assignee", 160), ("title", 320)]),
    previousRows: rows,
    nextRows: rows
  ) == .rebuild)
}

@Test func firstChangedAxisOffsetPicksTheEarliestDifference() {
  let previous = geometryItems([("a", 100), ("b", 200), ("c", 300)])

  #expect(digitalPageFirstChangedAxisOffset(previous: previous, next: previous) == nil)
  #expect(digitalPageFirstChangedAxisOffset(
    previous: previous,
    next: geometryItems([("a", 100), ("b", 250), ("c", 999)])
  ) == 100)
  #expect(digitalPageFirstChangedAxisOffset(
    previous: previous,
    next: geometryItems([("a", 100), ("b", 200), ("c", 301)])
  ) == 300)
}

@Test func recognitionGateBoundsConcurrentWork() async {
  let gate = DigitalPaperRecognitionGate(limit: 2)
  let tracker = RecognitionGateTracker()

  await withTaskGroup(of: Void.self) { group in
    for _ in 0..<8 {
      group.addTask {
        await gate.acquire()
        await tracker.enter()
        try? await Task.sleep(nanoseconds: 5_000_000)
        await tracker.exit()
        await gate.release()
      }
    }
  }

  let maxActive = await tracker.maxActive
  let completed = await tracker.completed
  #expect(maxActive <= 2)
  #expect(completed == 8)
}

@Test func recognitionGateSerializesWithLimitOne() async {
  let gate = DigitalPaperRecognitionGate(limit: 1)
  let tracker = RecognitionGateTracker()

  await withTaskGroup(of: Void.self) { group in
    for _ in 0..<4 {
      group.addTask {
        await gate.acquire()
        await tracker.enter()
        try? await Task.sleep(nanoseconds: 2_000_000)
        await tracker.exit()
        await gate.release()
      }
    }
  }

  let maxActive = await tracker.maxActive
  let completed = await tracker.completed
  #expect(maxActive == 1)
  #expect(completed == 4)
}

private actor RecognitionGateTracker {
  private(set) var active = 0
  private(set) var maxActive = 0
  private(set) var completed = 0

  func enter() {
    active += 1
    maxActive = max(maxActive, active)
  }

  func exit() {
    active -= 1
    completed += 1
  }
}
