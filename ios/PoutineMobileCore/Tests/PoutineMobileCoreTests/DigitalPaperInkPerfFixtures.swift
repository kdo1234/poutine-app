import Foundation

#if canImport(PencilKit)
import PencilKit
#if canImport(UIKit)
import UIKit
private let fixtureInkColor = UIColor(red: 0.14, green: 0.13, blue: 0.11, alpha: 1)
#else
import AppKit
private let fixtureInkColor = NSColor(srgbRed: 0.14, green: 0.13, blue: 0.11, alpha: 1)
#endif
@testable import PoutineMobileCore

/// Deterministic handwriting-like PencilKit strokes for the 2k-stroke
/// freeform perf and sidecar-size tests: short wiggly strokes (~48 control
/// points, ~1.2 pt apart, like a pen stroke sampled at 240 Hz) laid out in
/// lines across a 1400 pt wide page.
struct DigitalPaperInkFixture {
  private var seed: UInt64 = 0x9E37_79B9_7F4A_7C15
  private var created = Date(timeIntervalSinceReferenceDate: 800_000_000)

  mutating func nextUnit() -> Double {
    seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
    return Double(seed >> 11) / Double(1 << 53)
  }

  mutating func stroke(index: Int, pointCount: Int = 48) -> PKStroke {
    let column = index % 70
    let line = index / 70
    let originX = 20 + Double(column) * 19
    let originY = 40 + Double(line) * 64
    var points: [PKStrokePoint] = []
    points.reserveCapacity(pointCount)
    var x = originX
    var y = originY
    let heading = nextUnit() * .pi * 2
    for step in 0..<pointCount {
      let angle = heading + sin(Double(step) / 5) * 1.4
      x += cos(angle) * 1.2
      y += sin(angle) * 1.2
      points.append(PKStrokePoint(
        location: CGPoint(x: x, y: y),
        timeOffset: Double(step) / 240,
        size: CGSize(width: 2.2, height: 2.2),
        opacity: 1,
        force: 0.4 + nextUnit() * 0.5,
        azimuth: nextUnit() * .pi,
        altitude: 0.6 + nextUnit() * 0.6
      ))
    }
    created = created.addingTimeInterval(0.731)
    let path = PKStrokePath(controlPoints: points, creationDate: created)
    return PKStroke(ink: PKInk(.pen, color: fixtureInkColor), path: path, transform: .identity, mask: nil)
  }

  /// Plain stroke arrays, not a `PKDrawing`: building a `PKDrawing` on a
  /// macOS test host can trap inside PencilKit's replica queue (CFEqual on a
  /// NULL replica id), so the tests drive the stroke-level adapters.
  mutating func strokes(count: Int) -> [PKStroke] {
    (0..<count).map { stroke(index: $0) }
  }
}

/// Regions over consecutive runs of `ids` (`regionCount` regions, two per
/// group), each outline the member ink's bounds.
func digitalPageFixtureRegions(ids: [String], strokes: [PKStroke], regionCount: Int = 40, membersPerRegion: Int = 25) -> [DigitalInkRegion] {
  (0..<regionCount).map { regionIndex in
    let range = (regionIndex * membersPerRegion)..<min(ids.count, (regionIndex + 1) * membersPerRegion)
    let bounds = range.reduce(CGRect.null) { $0.union(strokes[$1].renderBounds) }
    let outline = [
      DigitalInkPoint(x: bounds.minX, y: bounds.minY),
      DigitalInkPoint(x: bounds.maxX, y: bounds.minY),
      DigitalInkPoint(x: bounds.maxX, y: bounds.maxY),
      DigitalInkPoint(x: bounds.minX, y: bounds.maxY),
    ]
    return DigitalInkRegion(
      id: "region_perf_\(regionIndex)",
      groupId: "rgroup_perf_\(regionIndex / 2)",
      groupType: .task,
      attribute: regionIndex.isMultiple(of: 2) ? .title : .body,
      strokeIds: Array(ids[range]),
      boundingPath: outline,
      extractedText: "Region \(regionIndex)",
      recognitionStatus: .recognized,
      lastRecognizedTextStrokeFingerprint: digitalPageTextStrokeFingerprint(Set(ids[range]))
    )
  }
}

#endif

/// Median wall-clock milliseconds of `iterations` runs of `body`.
func digitalPageMedianMilliseconds(iterations: Int, _ body: () throws -> Void) rethrows -> Double {
  var samples: [Double] = []
  samples.reserveCapacity(iterations)
  for _ in 0..<iterations {
    let start = DispatchTime.now().uptimeNanoseconds
    try body()
    samples.append(Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000)
  }
  return samples.sorted()[samples.count / 2]
}
