import CoreGraphics
import Foundation
import Testing
@testable import PoutineMobileCore

// P1: one shape layer per region; only changed regions are re-laid out.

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

// MARK: - Overlay layers

@Test func overlayItemsCarryTheRegionLabelAndAccent() {
  let rows = [DigitalPaperRow(id: "g2", type: .note, objectId: "note_1")]
  let items = digitalPageRegionOverlayItems(
    regions: [
      region("r1", status: .recognized, text: "Buy oat milk for the office"),
      region("r2", group: "g2", attribute: .body),
      region("r3", attribute: .sketch),
      region("r4", attribute: .dueDate, status: .error),
      region("r5", attribute: .assignee, status: .recognizing),
    ],
    rows: rows
  )
  #expect(items.map(\.label) == ["Task title · Buy oat milk for t", "Task body ✓", "Sketch", "Task due · !", "Task assignee · …"])
  #expect(items.map(\.accent) == [.task, .task, .sketch, .error, .task])
  #expect(items[0].outline == [CGPoint(x: 0, y: 0), CGPoint(x: 50, y: 0), CGPoint(x: 50, y: 50), CGPoint(x: 0, y: 50)])
}

@Test func overlayDiffTouchesOnlyChangedRegions() {
  let before = digitalPageRegionOverlayItems(regions: [region("r1"), region("r2"), region("r3")], rows: [])
  var changed = region("r2", status: .recognized, text: "Call Sam")
  changed.updatedAt = Date(timeIntervalSince1970: 99)
  let after = digitalPageRegionOverlayItems(regions: [region("r1"), changed, region("r4")], rows: [])
  let diff = digitalPageRegionOverlayDiff(previous: Dictionary(uniqueKeysWithValues: before.map { ($0.id, $0) }), next: after)
  #expect(diff.upserted.map(\.id) == ["r2", "r4"])
  #expect(diff.removedIds == ["r3"])
  let none = digitalPageRegionOverlayDiff(previous: Dictionary(uniqueKeysWithValues: after.map { ($0.id, $0) }), next: after)
  #expect(none.upserted.isEmpty && none.removedIds.isEmpty)
}
