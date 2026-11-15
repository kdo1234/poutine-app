#if canImport(PencilKit)
import Foundation
import PencilKit
import Testing
@testable import PoutineMobileCore

// P1: cached per-stroke keys — the cache must return exactly what the direct
// (uncached) adapters compute, and recompute when a stroke moves/recolors.

@Test func strokeCacheReturnsTheDirectIdentityKeyFingerprintAndBounds() {
  var fixture = DigitalPaperInkFixture()
  let strokes = fixture.strokes(count: 30)
  var cache = DigitalPaperStrokeCache()
  for _ in 0..<2 {
    let snapshots = cache.snapshots(of: strokes)
    for (stroke, snapshot) in zip(strokes, snapshots) {
      #expect(snapshot.identityKey == digitalPageStrokeIdentityKey(stroke))
      #expect(snapshot.bounds == stroke.renderBounds)
      #expect(snapshot.transform == stroke.transform)
      #expect(cache.fingerprint(for: stroke) == digitalPageStrokeFingerprint(stroke))
    }
  }
}

@Test func freeformExportDoesNotUseAFingerprintAsTheStrokeId() {
  var fixture = DigitalPaperInkFixture()
  let stroke = fixture.stroke(index: 0)
  let exported = digitalPageFreeformInkStrokes(from: [stroke], ids: [], identityKeys: [])
  #expect(exported[0].strokeId != digitalPageStrokeFingerprint(stroke))
  #expect(exported[0].strokeId.hasPrefix("stroke_"))
}

@Test func strokeCacheFollowsAMovedStroke() {
  var fixture = DigitalPaperInkFixture()
  let original = fixture.stroke(index: 0)
  var moved = original
  moved.transform = CGAffineTransform(translationX: 120, y: 40)
  var cache = DigitalPaperStrokeCache()
  let before = cache.snapshots(of: [original])[0]
  let after = cache.snapshots(of: [moved])[0]
  #expect(before.identityKey == after.identityKey)
  #expect(after.bounds == moved.renderBounds)
  #expect(after.bounds != before.bounds)
  #expect(digitalPageStrokeFingerprint(moved) != digitalPageStrokeFingerprint(original))
  #expect(cache.sidecarStroke(for: moved, strokeId: "s", identityKey: after.identityKey)
    == digitalPaperInkStroke(from: moved, strokeId: "s", identityKey: after.identityKey).compactedForSidecar())
}

@Test func strokeCacheSidecarStrokeIsTheCompactedConversion() {
  var fixture = DigitalPaperInkFixture()
  let stroke = fixture.stroke(index: 3)
  var cache = DigitalPaperStrokeCache()
  let direct = digitalPaperInkStroke(from: stroke, strokeId: "stroke_a", identityKey: "key_a").compactedForSidecar()
  #expect(cache.sidecarStroke(for: stroke, strokeId: "stroke_a", identityKey: "key_a") == direct)
  // Cached conversion, different id: only the id changes.
  let renamed = cache.sidecarStroke(for: stroke, strokeId: "stroke_b", identityKey: "key_b")
  #expect(renamed.strokeId == "stroke_b")
  #expect(renamed.identityKey == "key_b")
  #expect(renamed.points == direct.points)
}

@Test func strokeCacheTrimDropsEntriesForStrokesNoLongerLive() {
  var fixture = DigitalPaperInkFixture()
  var cache = DigitalPaperStrokeCache()
  for index in 0..<600 {
    _ = cache.snapshots(of: [fixture.stroke(index: index)])
  }
  #expect(cache.entryCount >= 600)
  cache.trim(liveStrokeCount: 1)
  #expect(cache.entryCount == 0)
  // Within budget: kept.
  _ = cache.snapshots(of: [fixture.stroke(index: 0)])
  cache.trim(liveStrokeCount: 1)
  #expect(cache.entryCount > 0)
}

// MARK: - Sidecar compaction

@Test func sidecarCompactionSimplifiesAndRoundsPoints() {
  let points = (0..<40).map { index in
    DigitalInkPoint(
      x: 10 + Double(index) * 0.5 + 0.123456789,
      y: 20.987654321,
      pressure: 0.333333333,
      tiltX: 0.1234567,
      tiltY: -0.7654321,
      timestamp: Date(timeIntervalSinceReferenceDate: 800_000_000)
    )
  }
  let compacted = DigitalInkStroke(strokeId: "s", points: points).compactedForSidecar()
  #expect(compacted.points.count < points.count)
  #expect(compacted.points.first?.x == 10.12)
  #expect(compacted.points.first?.y == 20.99)
  #expect(compacted.points.first?.pressure == 0.333)
  #expect(compacted.points.first?.tiltX == 0.123)
  #expect(compacted.points.first?.tiltY == -0.765)
  #expect(compacted.compactedForSidecar() == compacted)
}
#endif
