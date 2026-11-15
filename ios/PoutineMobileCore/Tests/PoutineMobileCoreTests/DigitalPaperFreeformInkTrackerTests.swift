import CoreGraphics
import Foundation
import Testing
@testable import PoutineMobileCore

// P1: incremental freeform ink bookkeeping — the tracker reports only what a
// drawing change touched, and region upkeep (pruning, outlines, HTR) only
// visits regions that own a touched stroke.

private func snap(_ key: String, x: Double = 0, y: Double = 0, transform: CGAffineTransform = .identity) -> DigitalPaperFreeformStrokeSnapshot {
  DigitalPaperFreeformStrokeSnapshot(
    identityKey: key,
    transform: transform,
    bounds: CGRect(x: x, y: y, width: 10, height: 10).applying(transform)
  )
}

private func sequentialIds() -> () -> String {
  var next = 0
  return {
    next += 1
    return "stroke_\(next)"
  }
}

private func region(_ id: String, strokes: [String], attribute: DigitalRegionAttribute = .title, outline: [DigitalInkPoint]? = nil) -> DigitalInkRegion {
  DigitalInkRegion(
    id: id,
    groupId: "rgroup_\(id)",
    attribute: attribute,
    strokeIds: strokes,
    boundingPath: outline ?? [
      DigitalInkPoint(x: 0, y: 0),
      DigitalInkPoint(x: 100, y: 0),
      DigitalInkPoint(x: 100, y: 100),
    ],
    updatedAt: Date(timeIntervalSince1970: 1)
  )
}

// MARK: - Tracker

@Test func trackerReportsOnlyTheAppendedStroke() {
  var tracker = DigitalPaperFreeformInkTracker()
  let makeId = sequentialIds()
  let first = tracker.update([snap("a"), snap("b")], makeId: makeId)
  #expect(first.ids == ["stroke_1", "stroke_2"])
  #expect(first.addedIds == ["stroke_1", "stroke_2"])

  let unchanged = tracker.update([snap("a"), snap("b")], makeId: makeId)
  #expect(unchanged.isEmpty)
  #expect(unchanged.ids == ["stroke_1", "stroke_2"])

  let appended = tracker.update([snap("a"), snap("b"), snap("c", x: 500, y: 900)], makeId: makeId)
  #expect(appended.addedIds == ["stroke_3"])
  #expect(appended.newlyMintedIndices == [2])
  #expect(appended.removedIds.isEmpty)
  #expect(appended.movedDeltas.isEmpty)
  #expect(appended.grownBounds == CGRect(x: 500, y: 900, width: 10, height: 10))
  #expect(tracker.liveIds == ["stroke_1", "stroke_2", "stroke_3"])
  #expect(tracker.liveIdentityKeys == ["a", "b", "c"])
}

@Test func trackerReportsErasedStrokes() {
  var tracker = DigitalPaperFreeformInkTracker()
  let makeId = sequentialIds()
  _ = tracker.update([snap("a"), snap("b"), snap("c")], makeId: makeId)
  let erased = tracker.update([snap("a"), snap("c")], makeId: makeId)
  #expect(erased.removedIds == ["stroke_2"])
  #expect(erased.addedIds.isEmpty)
  #expect(erased.ids == ["stroke_1", "stroke_3"])
}

@Test func trackerReportsALassoMoveAsADeltaNotAnEraseAndRedraw() {
  var tracker = DigitalPaperFreeformInkTracker()
  let makeId = sequentialIds()
  _ = tracker.update([snap("a", transform: CGAffineTransform(translationX: 5, y: 0)), snap("b")], makeId: makeId)
  let moved = tracker.update([snap("a", transform: CGAffineTransform(translationX: 35, y: 40)), snap("b")], makeId: makeId)
  #expect(moved.addedIds.isEmpty)
  #expect(moved.removedIds.isEmpty)
  #expect(moved.ids == ["stroke_1", "stroke_2"])
  let delta = try? #require(moved.movedDeltas["stroke_1"])
  #expect(delta.map { CGAffineTransform(translationX: 5, y: 0).concatenating($0) } == CGAffineTransform(translationX: 35, y: 40))
  #expect(moved.grownBounds == CGRect(x: 35, y: 40, width: 10, height: 10))
  #expect(tracker.bounds(of: ["stroke_1"]) == CGRect(x: 35, y: 40, width: 10, height: 10))
}

@Test func trackerCaptureResolutionMatchesTheIdentityTable() {
  var tracker = DigitalPaperFreeformInkTracker()
  let makeId = sequentialIds()
  _ = tracker.update([snap("a")], makeId: makeId)
  let change = tracker.update([snap("a"), snap("outline")], makeId: makeId)
  #expect(digitalPageCaptureOutlineIndex(previousStrokeCount: 1, resolution: change.resolution, inkTouchSinceLastChange: true) == 1)
}

// MARK: - Region upkeep

@Test func regionUpkeepVisitsOnlyRegionsOwningAnErasedStroke() {
  let regions = [
    region("r1", strokes: ["s1", "s2"]),
    region("r2", strokes: ["s3"]),
    region("r3", strokes: ["s4"], attribute: .sketch),
    region("r4", strokes: ["s5"]),
  ]
  var change = DigitalPaperFreeformInkChange()
  change.removedIds = ["s2", "s3", "s4"]
  let update = digitalPageFreeformRegionsApplying(change, to: regions, index: DigitalPaperRegionStrokeIndex(regions: regions), date: Date(timeIntervalSince1970: 50))
  #expect(update.regions.map(\.id) == ["r1", "r3", "r4"])
  #expect(update.regions[0].strokeIds == ["s1"])
  #expect(update.regions[1].strokeIds.isEmpty) // sketch regions survive empty
  #expect(update.regions[2] == regions[3]) // untouched: not even re-dated
  #expect(update.membershipChangedRegionIds == ["r1", "r3"])
  #expect(update.droppedRegionIds == ["r2"])
  #expect(update.hasChanges)
}

@Test func regionUpkeepMatchesTheFullPruneOnRandomEdits() {
  var seed: UInt64 = 42
  func next(_ bound: Int) -> Int {
    seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
    return Int((seed >> 33) % UInt64(bound))
  }
  for _ in 0..<50 {
    let allIds = (0..<60).map { "s\($0)" }
    let regions = (0..<8).map { index in
      region("r\(index)", strokes: (0..<(1 + next(6))).map { _ in allIds[next(60)] }, attribute: next(4) == 0 ? .sketch : .title)
    }
    var change = DigitalPaperFreeformInkChange()
    change.removedIds = Set((0..<next(20)).map { _ in allIds[next(60)] })
    let live = Set(allIds).subtracting(change.removedIds)
    let incremental = digitalPageFreeformRegionsApplying(change, to: regions, index: DigitalPaperRegionStrokeIndex(regions: regions))
    let full = digitalPageRegionsPruningMissingStrokes(regions, liveStrokeIds: live)
    #expect(incremental.regions.map(\.id) == full.map(\.id))
    #expect(incremental.regions.map(\.strokeIds) == full.map(\.strokeIds))
  }
}

@Test func regionOutlineFollowsItsInkWhenAllMembersMoveTogether() {
  let regions = [region("r1", strokes: ["s1", "s2"]), region("r2", strokes: ["s3", "s4"])]
  var change = DigitalPaperFreeformInkChange()
  let delta = CGAffineTransform(translationX: 30, y: 40)
  change.movedDeltas = ["s1": delta, "s2": delta, "s3": delta]
  let update = digitalPageFreeformRegionsApplying(change, to: regions, index: DigitalPaperRegionStrokeIndex(regions: regions), date: Date(timeIntervalSince1970: 50))
  #expect(update.regions[0].boundingPath.map(\.x) == [30, 130, 130])
  #expect(update.regions[0].boundingPath.map(\.y) == [40, 40, 140])
  #expect(update.regions[0].strokeIds == ["s1", "s2"])
  // Only part of r2 moved: its outline stays where the user drew it.
  #expect(update.regions[1] == regions[1])
  #expect(update.movedRegionIds == ["r1"])
  // Moving ink never re-runs HTR.
  #expect(update.membershipChangedRegionIds.isEmpty)
}

@Test func regionOutlineStaysWhenMembersMovedDifferently() {
  let regions = [region("r1", strokes: ["s1", "s2"])]
  var change = DigitalPaperFreeformInkChange()
  change.movedDeltas = ["s1": CGAffineTransform(translationX: 30, y: 0), "s2": CGAffineTransform(translationX: 0, y: 30)]
  let update = digitalPageFreeformRegionsApplying(change, to: regions, index: DigitalPaperRegionStrokeIndex(regions: regions))
  #expect(update.regions == regions)
  #expect(!update.hasChanges)
}

@Test func regionIndexFindsRegionsByStroke() {
  let regions = [region("r1", strokes: ["s1", "s2"]), region("r2", strokes: ["s2", "s3"])]
  let index = DigitalPaperRegionStrokeIndex(regions: regions)
  #expect(index.regionIds(touching: ["s2"]) == ["r1", "r2"])
  #expect(index.regionIds(touching: ["s3", "nope"]) == ["r2"])
  #expect(index.regionIds(touching: [String]()).isEmpty)
}
