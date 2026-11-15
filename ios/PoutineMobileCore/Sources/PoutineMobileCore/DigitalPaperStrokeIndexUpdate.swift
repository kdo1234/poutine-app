import Foundation

/// One sized item along a table axis (a column width or a row height) used to
/// compare page-geometry snapshots for the persistent stroke→cell index.
public struct DigitalPaperGeometryItem: Equatable, Sendable {
  public var id: String
  public var size: Double

  public init(id: String, size: Double) {
    self.id = id
    self.size = size
  }
}

/// How the persistent stroke→cell index should react to a geometry change.
public enum DigitalPaperStrokeIndexUpdate: Equatable, Sendable {
  /// Geometry is identical — the index is still valid as-is.
  case unchanged
  /// Same rows and columns in the same order, only sizes changed. Strokes
  /// whose bounds end before BOTH affected offsets can only intersect cells
  /// whose rects did not move, so they keep their existing assignment; only
  /// strokes at/beyond an affected offset need geometric re-classification.
  /// An axis without changes reports `.infinity` (nothing affected on it).
  case remap(affectedXStart: Double, affectedYStart: Double)
  /// Structure changed (rows/columns added, removed, or reordered) — the
  /// safety path: rebuild the whole index from the live canvas.
  case rebuild
}

/// Compare two table-geometry snapshots and decide the cheapest safe way to
/// bring the stroke→cell index up to date.
public func digitalPageStrokeIndexUpdate(
  previousColumns: [DigitalPaperGeometryItem],
  nextColumns: [DigitalPaperGeometryItem],
  previousRows: [DigitalPaperGeometryItem],
  nextRows: [DigitalPaperGeometryItem]
) -> DigitalPaperStrokeIndexUpdate {
  guard previousColumns.map(\.id) == nextColumns.map(\.id),
        previousRows.map(\.id) == nextRows.map(\.id)
  else { return .rebuild }
  let affectedXStart = digitalPageFirstChangedAxisOffset(previous: previousColumns, next: nextColumns)
  let affectedYStart = digitalPageFirstChangedAxisOffset(previous: previousRows, next: nextRows)
  if affectedXStart == nil, affectedYStart == nil { return .unchanged }
  return .remap(
    affectedXStart: affectedXStart ?? .infinity,
    affectedYStart: affectedYStart ?? .infinity
  )
}

/// Offset (prefix sum of item sizes) where the first size difference starts,
/// or nil when all sizes match. Cell rects strictly before this offset are
/// unchanged; everything at/after it may have shifted or resized.
func digitalPageFirstChangedAxisOffset(
  previous: [DigitalPaperGeometryItem],
  next: [DigitalPaperGeometryItem]
) -> Double? {
  var offset = 0.0
  for index in previous.indices {
    if previous[index].size != next[index].size { return offset }
    offset += previous[index].size
  }
  return nil
}

/// Bounded async gate for handwriting-recognition work. Limits how many
/// expensive operations (Vision OCR requests, MLX normalization prompts) run
/// concurrently while keeping FIFO wakeup order for fairness.
public actor DigitalPaperRecognitionGate {
  private let limit: Int
  private var active = 0
  private var waiters: [CheckedContinuation<Void, Never>] = []

  public init(limit: Int) {
    self.limit = max(1, limit)
  }

  public func acquire() async {
    if active < limit {
      active += 1
      return
    }
    await withCheckedContinuation { continuation in
      waiters.append(continuation)
    }
    // Resumed by release(): the releasing task hands its slot over without
    // touching `active`, so the count stays balanced.
  }

  public func release() {
    if waiters.isEmpty {
      active = max(0, active - 1)
    } else {
      waiters.removeFirst().resume()
    }
  }
}
