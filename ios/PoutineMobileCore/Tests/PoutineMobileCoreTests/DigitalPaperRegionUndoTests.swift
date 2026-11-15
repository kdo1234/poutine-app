import CoreGraphics
import Foundation
import Testing
@testable import PoutineMobileCore

// P1: region add/remove are undoable (the removed row comes back too).

private func squarePath(_ x: Double, _ y: Double, _ size: Double) -> [DigitalInkPoint] {
  [
    DigitalInkPoint(x: x, y: y),
    DigitalInkPoint(x: x + size, y: y),
    DigitalInkPoint(x: x + size, y: y + size),
    DigitalInkPoint(x: x, y: y + size),
  ]
}

private func region(_ id: String, group: String = "g1", attribute: DigitalRegionAttribute = .title, status: HandwritingRecognitionStatus = .idle, text: String = "") -> DigitalInkRegion {
  DigitalInkRegion(
    id: id,
    groupId: group,
    attribute: attribute,
    strokeIds: ["s_\(id)"],
    boundingPath: squarePath(0, 0, 50),
    extractedText: text,
    recognitionStatus: status
  )
}

// MARK: - Region undo

@Test func removingTheLastRegionOfAnUnlinkedGroupDropsItsRowAndUndoRestoresBoth() {
  var regions = [region("r1", group: "g1"), region("r2", group: "g2"), region("r3", group: "g2")]
  var rows = [DigitalPaperRow(id: "g1", type: .task), DigitalPaperRow(id: "g2", type: .task)]
  let originalRegions = regions
  let originalRows = rows
  let removal = try? #require(digitalPageRemovingRegion(id: "r1", regions: &regions, rows: &rows))
  #expect(regions.map(\.id) == ["r2", "r3"])
  #expect(rows.map(\.id) == ["g2"])
  if let removal { digitalPageRestoringRegion(removal, regions: &regions, rows: &rows) }
  #expect(regions == originalRegions)
  #expect(rows == originalRows)
}

@Test func removingARegionKeepsALinkedRowAndAGroupWithOtherRegions() {
  var regions = [region("r1", group: "g1"), region("r2", group: "g2"), region("r3", group: "g2")]
  var rows = [DigitalPaperRow(id: "g1", type: .task, objectId: "task_1"), DigitalPaperRow(id: "g2", type: .task)]
  let linked = digitalPageRemovingRegion(id: "r1", regions: &regions, rows: &rows)
  #expect(linked?.droppedRow == nil)
  #expect(rows.count == 2)
  let sibling = digitalPageRemovingRegion(id: "r2", regions: &regions, rows: &rows)
  #expect(sibling?.droppedRow == nil)
  #expect(rows.count == 2)
  #expect(digitalPageRemovingRegion(id: "missing", regions: &regions, rows: &rows) == nil)
}

@Test func restoringARegionTwiceDoesNotDuplicateIt() {
  var regions = [region("r1")]
  var rows = [DigitalPaperRow(id: "g1", type: .task)]
  guard let removal = digitalPageRemovingRegion(id: "r1", regions: &regions, rows: &rows) else {
    Issue.record("expected a removal")
    return
  }
  digitalPageRestoringRegion(removal, regions: &regions, rows: &rows)
  digitalPageRestoringRegion(removal, regions: &regions, rows: &rows)
  #expect(regions.map(\.id) == ["r1"])
  #expect(rows.map(\.id) == ["g1"])
}
