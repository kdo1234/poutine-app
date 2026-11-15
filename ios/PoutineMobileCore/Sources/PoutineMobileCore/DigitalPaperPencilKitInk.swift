#if canImport(PencilKit)
import Foundation
import PencilKit
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

// PencilKit → paper-ink adapters shared by the grid and freeform editors
// (they used to be duplicated in both controllers), plus the per-stroke cache
// that lets a drawing-change event skip the expensive per-stroke work
// (string keys, point conversion, compaction) for strokes it has already seen.
// Lives in the core package so the 2k-stroke perf test can drive real
// `PKDrawing`s on macOS.

// MARK: - Color

/// sRGB components of a PencilKit ink color. `UIColor.getRed` on iOS; on
/// macOS the color is converted to sRGB first (NSColor raises otherwise).
func digitalPaperInkRGBA(_ ink: PKInk) -> (red: Double, green: Double, blue: Double, alpha: Double) {
  var red: CGFloat = 0
  var green: CGFloat = 0
  var blue: CGFloat = 0
  var alpha: CGFloat = 1
  #if canImport(UIKit)
  ink.color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
  #else
  (ink.color.usingColorSpace(.extendedSRGB) ?? ink.color).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
  #endif
  return (Double(red), Double(green), Double(blue), Double(alpha))
}

// MARK: - Stroke keys

/// Transform- and color-invariant stroke identity: PencilKit keeps a stroke's
/// `path` (creation date, untransformed points) when the stroke is lasso-moved
/// or recolored and changes only `transform` / `ink`, so this key re-finds the
/// stroke's stable id after those edits. Persisted as `identityKey`.
public func digitalPageStrokeIdentityKey(_ stroke: PKStroke) -> String {
  let path = stroke.path
  let count = path.count
  let created = String(format: "%.4f", path.creationDate.timeIntervalSinceReferenceDate)
  guard count > 0 else { return "k1|\(created)|0" }
  let samples = Array(Set([0, count / 4, count / 2, (count * 3) / 4, count - 1])).sorted().map { index -> String in
    let point = path[index]
    return String(format: "%.2f,%.2f,%.3f", point.location.x, point.location.y, point.timeOffset)
  }
  return (["k1", created, String(count)] + samples).joined(separator: "|")
}

/// Position, bounds and color stroke fingerprint. The grid editor's stroke →
/// cell index key, and (freeform) the pre-stable-id stroke id that old
/// sidecars stored.
public func digitalPageStrokeFingerprint(_ stroke: PKStroke) -> String {
  let path = stroke.path
  guard let first = path.first, let last = path.last else {
    return "\(stroke.renderBounds.integral)"
  }
  let points = Array(path)
  let sampleIndices = Array(Set([
    0,
    max(0, points.count / 4),
    max(0, points.count / 2),
    max(0, (points.count * 3) / 4),
    max(0, points.count - 1),
  ])).sorted()
  let sampleFingerprint = sampleIndices.map { index -> String in
    let location = points[index].location
    return "\(String(format: "%.2f", location.x)),\(String(format: "%.2f", location.y))"
  }.joined(separator: ";")
  let color = digitalPaperInkRGBA(stroke.ink)
  return [
    stroke.ink.inkType.rawValue,
    String(format: "%.3f", color.red),
    String(format: "%.3f", color.green),
    String(format: "%.3f", color.blue),
    String(format: "%.3f", color.alpha),
    String(format: "%.1f", first.location.x),
    String(format: "%.1f", first.location.y),
    String(format: "%.1f", last.location.x),
    String(format: "%.1f", last.location.y),
    String(path.count),
    String(format: "%.1f", stroke.renderBounds.minX),
    String(format: "%.1f", stroke.renderBounds.minY),
    String(format: "%.1f", stroke.renderBounds.width),
    String(format: "%.1f", stroke.renderBounds.height),
    sampleFingerprint,
  ].joined(separator: "|")
}

// MARK: - Conversion

/// One PencilKit stroke as a sidecar `DigitalInkStroke`. Points are exported
/// in canvas coordinates, i.e. with the stroke's lasso transform applied.
public func digitalPaperInkStroke(from pkStroke: PKStroke, strokeId: String, identityKey: String? = nil) -> DigitalInkStroke {
  let tool: DigitalInkTool
  switch pkStroke.ink.inkType {
  case .pen: tool = .pen
  case .pencil: tool = .pencil
  case .marker: tool = .marker
  default: tool = .pen
  }
  let color = digitalPaperInkRGBA(pkStroke.ink)
  let hex = String(format: "#%02X%02X%02X", Int(color.red * 255), Int(color.green * 255), Int(color.blue * 255))
  let path = pkStroke.path
  let transform = pkStroke.transform
  let startDate = path.creationDate
  let points = (0..<path.count).map { idx -> DigitalInkPoint in
    let pt = path[idx]
    let location = pt.location.applying(transform)
    return DigitalInkPoint(
      x: Double(location.x),
      y: Double(location.y),
      pressure: Double(pt.force),
      tiltX: Double(cos(pt.azimuth) * cos(pt.altitude)),
      tiltY: Double(sin(pt.azimuth) * cos(pt.altitude)),
      timestamp: startDate.addingTimeInterval(pt.timeOffset)
    )
  }
  return DigitalInkStroke(strokeId: strokeId, identityKey: identityKey, tool: tool, color: hex, points: points)
}

/// Export freeform strokes for the sidecar (uncached, uncompacted).
/// `ids`/`identityKeys` are index-aligned with `strokes`.
public func digitalPageFreeformInkStrokes(from strokes: [PKStroke], ids: [String], identityKeys: [String]) -> [DigitalInkStroke] {
  strokes.enumerated().map { index, pkStroke -> DigitalInkStroke in
    let strokeId = index < ids.count ? ids[index] : "stroke_\(UUID().uuidString.lowercased())"
    let identityKey = index < identityKeys.count ? identityKeys[index] : digitalPageStrokeIdentityKey(pkStroke)
    return digitalPaperInkStroke(from: pkStroke, strokeId: strokeId, identityKey: identityKey)
  }
}

// MARK: - Per-stroke cache

/// Allocation-free stand-in for a stroke's path: creation date, point count
/// and three untransformed samples. Two strokes with equal probes have equal
/// identity keys (a pasted copy shares its original's key anyway).
struct DigitalPaperStrokePathProbe: Hashable {
  // periphery:ignore - decoded field, never read
  var created: Double
  var count: Int
  var firstX = 0.0, firstY = 0.0, middleX = 0.0, middleY = 0.0, lastX = 0.0, lastY = 0.0

  init(_ path: PKStrokePath) {
    created = path.creationDate.timeIntervalSinceReferenceDate
    count = path.count
    guard !path.isEmpty else { return }
    let first = path[0].location, middle = path[count / 2].location, last = path[count - 1].location
    (firstX, firstY) = (Double(first.x), Double(first.y))
    (middleX, middleY) = (Double(middle.x), Double(middle.y))
    (lastX, lastY) = (Double(last.x), Double(last.y))
  }
}

/// A path probe plus where the stroke is placed (its lasso transform).
struct DigitalPaperStrokePlacementProbe: Hashable {
  // periphery:ignore - decoded field, never read
  var path: DigitalPaperStrokePathProbe
  // periphery:ignore - decoded field, never read
  var a, b, c, d, tx, ty: Double

  init(_ stroke: PKStroke, path: DigitalPaperStrokePathProbe) {
    self.path = path
    let t = stroke.transform
    (a, b, c, d, tx, ty) = (Double(t.a), Double(t.b), Double(t.c), Double(t.d), Double(t.tx), Double(t.ty))
  }
}

/// A placement probe plus the ink (type and color) — everything the
/// fingerprint and the sidecar conversion depend on.
struct DigitalPaperStrokeInkProbe: Hashable {
  // periphery:ignore - decoded field, never read
  var placement: DigitalPaperStrokePlacementProbe
  // periphery:ignore - decoded field, never read
  var inkType: String
  // periphery:ignore - decoded field, never read
  var red, green, blue, alpha: Double

  init(_ stroke: PKStroke, placement: DigitalPaperStrokePlacementProbe) {
    self.placement = placement
    inkType = stroke.ink.inkType.rawValue
    (red, green, blue, alpha) = digitalPaperInkRGBA(stroke.ink)
  }
}

/// Memoizes the per-stroke work of a drawing-change event (identity key,
/// render bounds, fingerprint, sidecar conversion) so each is computed once
/// per distinct stroke instead of once per stroke per event/pass. Keys are
/// cheap probes; a moved or recolored stroke gets a new placement/ink probe
/// and is recomputed. Main-actor use only (value type, owned by an editor).
public struct DigitalPaperStrokeCache {
  private var identityKeys: [DigitalPaperStrokePathProbe: String] = [:]
  private var bounds: [DigitalPaperStrokePlacementProbe: CGRect] = [:]
  private var fingerprints: [DigitalPaperStrokeInkProbe: String] = [:]
  private var sidecarStrokes: [DigitalPaperStrokeInkProbe: DigitalInkStroke] = [:]

  public init() {}

  // periphery:ignore - read only by tests
  var entryCount: Int {
    identityKeys.count + bounds.count + fingerprints.count + sidecarStrokes.count
  }

  public mutating func identityKey(for stroke: PKStroke) -> String {
    let probe = DigitalPaperStrokePathProbe(stroke.path)
    if let key = identityKeys[probe] { return key }
    let key = digitalPageStrokeIdentityKey(stroke)
    identityKeys[probe] = key
    return key
  }

  public mutating func fingerprint(for stroke: PKStroke) -> String {
    let probe = DigitalPaperStrokeInkProbe(stroke, placement: DigitalPaperStrokePlacementProbe(stroke, path: DigitalPaperStrokePathProbe(stroke.path)))
    if let fingerprint = fingerprints[probe] { return fingerprint }
    let fingerprint = digitalPageStrokeFingerprint(stroke)
    fingerprints[probe] = fingerprint
    return fingerprint
  }

  /// One stroke as the freeform tracker observes it. Identity is the stable
  /// key only; a fingerprint is not an id.
  public mutating func snapshot(of stroke: PKStroke) -> DigitalPaperFreeformStrokeSnapshot {
    let pathProbe = DigitalPaperStrokePathProbe(stroke.path)
    let identityKey: String
    if let cached = identityKeys[pathProbe] {
      identityKey = cached
    } else {
      identityKey = digitalPageStrokeIdentityKey(stroke)
      identityKeys[pathProbe] = identityKey
    }
    let placement = DigitalPaperStrokePlacementProbe(stroke, path: pathProbe)
    let strokeBounds: CGRect
    if let cached = bounds[placement] {
      strokeBounds = cached
    } else {
      strokeBounds = stroke.renderBounds
      bounds[placement] = strokeBounds
    }
    return DigitalPaperFreeformStrokeSnapshot(
      identityKey: identityKey,
      transform: stroke.transform,
      bounds: strokeBounds
    )
  }

  public mutating func snapshots(of strokes: [PKStroke]) -> [DigitalPaperFreeformStrokeSnapshot] {
    strokes.map { snapshot(of: $0) }
  }

  /// Compacted sidecar form of `stroke` (see `compactedForSidecar`). The
  /// conversion is cached per placement and ink; only the ids are applied.
  public mutating func sidecarStroke(for stroke: PKStroke, strokeId: String, identityKey: String?) -> DigitalInkStroke {
    let probe = DigitalPaperStrokeInkProbe(stroke, placement: DigitalPaperStrokePlacementProbe(stroke, path: DigitalPaperStrokePathProbe(stroke.path)))
    var converted: DigitalInkStroke
    if let cached = sidecarStrokes[probe] {
      converted = cached
    } else {
      converted = digitalPaperInkStroke(from: stroke, strokeId: strokeId, identityKey: identityKey).compactedForSidecar()
      sidecarStrokes[probe] = converted
    }
    converted.strokeId = strokeId
    converted.identityKey = identityKey
    return converted
  }

  /// Drop everything once the cache holds far more entries than the drawing
  /// has strokes (erased, moved-away and recolored strokes); the next event
  /// repopulates the live ones.
  public mutating func trim(liveStrokeCount: Int) {
    let budget = 4 * max(0, liveStrokeCount) + 512
    guard identityKeys.count > budget || bounds.count > budget || fingerprints.count > budget || sidecarStrokes.count > budget else { return }
    identityKeys.removeAll(keepingCapacity: true)
    bounds.removeAll(keepingCapacity: true)
    fingerprints.removeAll(keepingCapacity: true)
    sidecarStrokes.removeAll(keepingCapacity: true)
  }
}
#endif
