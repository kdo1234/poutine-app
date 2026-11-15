#if canImport(PencilKit)
import Foundation
import PencilKit
import Testing
@testable import PoutineMobileCore

// 2k-stroke freeform page latency + sidecar size (P1; audit
// voice-drawing-paper.md P-H3/P-H4, freeform-paper-design.md "Perf").
//
// `LegacyFreeformPipeline` replays what the pre-P1 editor did per drawing
// change and per autosave, using the same shared adapters, so the new
// pipeline is measured against it on the same machine and build. Both run on
// `[PKStroke]` (see `DigitalPaperInkFixture.strokes`), so neither side pays
// `PKDrawing` costs (`bounds`, `dataRepresentation`) here; overlay repaint
// cost (the old full-content bitmap) is not measurable in a unit test.

/// Pre-P1 per-event work: identity keys for every stroke (resolve), again for
/// the stale-region scan, every region intersected with every live id; each
/// autosave converted every point of every stroke and encoded the pretty JSON
/// twice (write + `sizeWarning`).
struct LegacyFreeformPipeline {
  var table = DigitalPaperStrokeIdentityTable()
  var knownIds = Set<String>()
  var regions: [DigitalInkRegion] = []

  mutating func resolve(_ strokes: [PKStroke]) -> [String] {
    let observations = strokes.map {
      DigitalPaperStrokeObservation(identityKey: digitalPageStrokeIdentityKey($0))
    }
    return table.resolve(observations).ids
  }

  mutating func drawingDidChange(_ strokes: [PKStroke]) {
    let ids = resolve(strokes)
    let current = Set(ids)
    let removed = knownIds.subtracting(current)
    knownIds = current
    if !removed.isEmpty {
      regions = digitalPageRegionsPruningMissingStrokes(regions, liveStrokeIds: current)
    }
    // scheduleRecognitionForStaleRegions → strokeIdSet → resolve again.
    let live = Set(resolve(strokes))
    for region in regions where region.attribute != .sketch {
      let members = Set(region.strokeIds).intersection(live)
      _ = digitalPageRecognitionDecision(
        change: DigitalPaperDirtyCellChange(textFingerprints: members),
        currentTextFingerprints: members,
        lastRecognizedTextStrokeFingerprint: region.lastRecognizedTextStrokeFingerprint
      )
    }
    // updateCanvasContentGeometry → drawing.bounds (union of all strokes).
    _ = strokes.reduce(CGRect.null) { $0.union($1.renderBounds) }
  }

  mutating func autosaveDocument(_ strokes: [PKStroke], paperId: String) throws -> (document: DigitalPaperInkDocument, data: Data) {
    let ids = resolve(strokes)
    let keys = strokes.map(digitalPageStrokeIdentityKey)
    regions = digitalPageRegionsPruningMissingStrokes(regions, liveStrokeIds: Set(ids))
    let document = DigitalPaperInkDocument(
      paperId: paperId,
      createdAt: Date(timeIntervalSinceReferenceDate: 800_000_000),
      updatedAt: Date(timeIntervalSinceReferenceDate: 800_000_000),
      layout: .freeform,
      strokes: digitalPageFreeformInkStrokes(from: strokes, ids: ids, identityKeys: keys),
      regions: regions
    )
    // Pre-P1 encoding: pretty-printed, and encoded a second time for
    // `sizeWarning` (`estimatedByteSize`).
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    encoder.dateEncodingStrategy = .iso8601
    let data = try encoder.encode(document)
    _ = DigitalPaperSizeWarning(byteCount: try encoder.encode(document).count)
    return (document, data)
  }
}

/// P1 per-event work, as the editor now does it: cached snapshots → tracker
/// → region upkeep for touched regions only → HTR check for regions whose
/// membership changed.
struct IncrementalFreeformPipeline {
  var cache = DigitalPaperStrokeCache()
  var tracker = DigitalPaperFreeformInkTracker()
  var regions: [DigitalInkRegion] = []
  var regionIndex = DigitalPaperRegionStrokeIndex(regions: [])
  var inkExtent = CGRect.null

  mutating func drawingDidChange(_ strokes: [PKStroke]) {
    let change = tracker.update(cache.snapshots(of: strokes))
    cache.trim(liveStrokeCount: strokes.count)
    guard !change.isEmpty else { return }
    let update = digitalPageFreeformRegionsApplying(change, to: regions, index: regionIndex)
    if update.hasChanges {
      regions = update.regions
      regionIndex = DigitalPaperRegionStrokeIndex(regions: regions)
    }
    for region in regions where update.membershipChangedRegionIds.contains(region.id) {
      let members = Set(region.strokeIds.filter(tracker.isLive))
      _ = digitalPageRecognitionDecision(
        change: DigitalPaperDirtyCellChange(textFingerprints: members),
        currentTextFingerprints: members,
        lastRecognizedTextStrokeFingerprint: region.lastRecognizedTextStrokeFingerprint
      )
    }
    inkExtent = inkExtent.union(change.grownBounds)
  }
}

private let perfStrokeCount = 2000

@Test func freeformDrawingChangeOn2kStrokesIsIncremental() {
  var fixture = DigitalPaperInkFixture()
  var strokes = fixture.strokes(count: perfStrokeCount)
  var legacy = LegacyFreeformPipeline()
  let ids = legacy.resolve(strokes)
  legacy.knownIds = Set(ids)
  legacy.regions = digitalPageFixtureRegions(ids: ids, strokes: strokes)
  var incremental = IncrementalFreeformPipeline(tracker: DigitalPaperFreeformInkTracker(identityTable: legacy.table))
  incremental.drawingDidChange(strokes)
  incremental.regions = legacy.regions
  incremental.regionIndex = DigitalPaperRegionStrokeIndex(regions: legacy.regions)

  var nextIndex = perfStrokeCount
  let legacyMs = digitalPageMedianMilliseconds(iterations: 9) {
    strokes.append(fixture.stroke(index: nextIndex))
    nextIndex += 1
    legacy.drawingDidChange(strokes)
  }
  incremental.drawingDidChange(strokes)
  let appendMs = digitalPageMedianMilliseconds(iterations: 9) {
    strokes.append(fixture.stroke(index: nextIndex))
    nextIndex += 1
    incremental.drawingDidChange(strokes)
  }
  // Erase one stroke from the middle of a region: only that region is touched.
  let eraseMs = digitalPageMedianMilliseconds(iterations: 9) {
    strokes.remove(at: 10 + nextIndex % 500)
    nextIndex += 1
    incremental.drawingDidChange(strokes)
  }
  // Lasso-move one region's 25 strokes: its outline follows, no HTR.
  let moved = try? #require(incremental.regions.first { $0.id == "region_perf_30" })
  let movedIds = Set(moved?.strokeIds ?? [])
  let movedIndices = incremental.tracker.liveIds.indices.filter { movedIds.contains(incremental.tracker.liveIds[$0]) }
  let moveMs = digitalPageMedianMilliseconds(iterations: 9) {
    for index in movedIndices {
      strokes[index].transform = strokes[index].transform.translatedBy(x: 3, y: 2)
    }
    incremental.drawingDidChange(strokes)
  }
  print("P1-PERF 2k strokes perEvent legacyMs=\(legacyMs) appendMs=\(appendMs) eraseMs=\(eraseMs) lassoMoveMs=\(moveMs)")
  #expect(appendMs * 4 < legacyMs, "append \(appendMs) ms vs legacy \(legacyMs) ms")
  #expect(eraseMs * 4 < legacyMs, "erase \(eraseMs) ms vs legacy \(legacyMs) ms")
  #expect(moveMs * 2 < legacyMs, "lasso move \(moveMs) ms vs legacy \(legacyMs) ms")
  #expect(movedIndices.count == 25)
  let outlineX = incremental.regions.first { $0.id == "region_perf_30" }?.boundingPath.first?.x
  #expect(outlineX.map { abs($0 - ((moved?.boundingPath.first?.x ?? 0) + 27)) < 0.001 } == true)
  // The nine erased strokes all sat in regions and left them.
  #expect(incremental.regions.reduce(0) { $0 + $1.strokeIds.count } == 40 * 25 - 9)
}

@Test func freeformAutosaveOn2kStrokesIsCompactAndCached() throws {
  var fixture = DigitalPaperInkFixture()
  var strokes = fixture.strokes(count: perfStrokeCount)
  var legacy = LegacyFreeformPipeline()
  let ids = legacy.resolve(strokes)
  legacy.regions = digitalPageFixtureRegions(ids: ids, strokes: strokes)
  var legacyBytes = 0
  let legacyMs = try digitalPageMedianMilliseconds(iterations: 3) {
    legacyBytes = try legacy.autosaveDocument(strokes, paperId: "paper_perf").data.count
  }

  // P1 save: cached compacted sidecar strokes, one compact encode, size from
  // the encoded bytes.
  var incremental = IncrementalFreeformPipeline(tracker: DigitalPaperFreeformInkTracker(identityTable: legacy.table))
  incremental.drawingDidChange(strokes)
  func save() throws -> Data {
    let sidecarStrokes = strokes.indices.map { index in
      incremental.cache.sidecarStroke(
        for: strokes[index],
        strokeId: incremental.tracker.liveIds[index],
        identityKey: incremental.tracker.liveIdentityKeys[index]
      )
    }
    let document = DigitalPaperInkDocument(
      paperId: "paper_perf",
      createdAt: Date(timeIntervalSinceReferenceDate: 800_000_000),
      updatedAt: Date(timeIntervalSinceReferenceDate: 800_000_000),
      thumbnailPath: DigitalPaperInkDocument.thumbnailPath(paperId: "paper_perf"),
      layout: .freeform,
      strokes: sidecarStrokes,
      regions: legacy.regions
    )
    return try document.encodedJSON()
  }
  var coldBytes = 0
  let coldMs = try digitalPageMedianMilliseconds(iterations: 1) { coldBytes = try save().count }
  var nextIndex = perfStrokeCount
  var warmData = Data()
  let warmMs = try digitalPageMedianMilliseconds(iterations: 3) {
    strokes.append(fixture.stroke(index: nextIndex))
    nextIndex += 1
    incremental.drawingDidChange(strokes)
    warmData = try save()
  }
  print("P1-PERF 2k strokes autosave legacyMs=\(legacyMs) legacyBytes=\(legacyBytes) coldMs=\(coldMs) warmMs=\(warmMs) bytes=\(coldBytes)")

  // Sidecar size check: compacted + compact encoding is well under half.
  #expect(coldBytes * 3 < legacyBytes, "sidecar \(coldBytes) B vs legacy \(legacyBytes) B")
  #expect(warmMs * 2 < legacyMs, "warm save \(warmMs) ms vs legacy \(legacyMs) ms")
  let reloaded = try DigitalPaperInkDocument.decodeJSON(warmData)
  #expect(reloaded.strokes.count == perfStrokeCount + 3)
  #expect(reloaded.strokes.map(\.strokeId) == incremental.tracker.liveIds)
  #expect(reloaded.regions.count == 40)
  #expect(reloaded.thumbnailPath == "paper/paper_perf.thumb.webp")
}
#endif
