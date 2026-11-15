import CoreGraphics
import Foundation

// Pure freeform-paper helpers: lasso→region stroke capture, region recognition
// bookkeeping, and region-group → PaperRow projection. Everything here is
// UIKit-free so the region model is unit-testable and shared with the page
// editor controller in PoutinePlugins.

// MARK: - Ids

public func digitalPageFreeformRegionId() -> String {
  "region_" + digitalPageFreeformShortId()
}

public func digitalPageFreeformRegionGroupId() -> String {
  "rgroup_" + digitalPageFreeformShortId()
}

func digitalPageFreeformShortId() -> String {
  UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(12).lowercased()
}

// MARK: - Lasso capture

/// Whether `point` lies inside the closed polygon described by `path` (the
/// path is implicitly closed last→first). Uses the non-zero winding rule, not
/// even-odd: a hand-drawn lasso often loops around its ink twice or crosses
/// itself, and even-odd would carve those doubly-enclosed areas back out.
public func digitalPagePointInsideBoundingPath(x: Double, y: Double, path: [DigitalInkPoint]) -> Bool {
  guard path.count >= 3 else { return false }
  var winding = 0
  var j = path.count - 1
  for i in 0..<path.count {
    let start = path[j]
    let end = path[i]
    // Signed area test: > 0 when (x, y) is left of start→end.
    let side = (end.x - start.x) * (y - start.y) - (x - start.x) * (end.y - start.y)
    if start.y <= y {
      if end.y > y, side > 0 { winding += 1 }
    } else if end.y <= y, side < 0 {
      winding -= 1
    }
    j = i
  }
  return winding != 0
}

/// Stroke ids captured by a lasso outline. A stroke is a member when the
/// majority (> 50%) of its points fall inside the closed bounding path.
/// Membership is computed once at capture time and is authoritative from then
/// on — later geometry changes never re-derive it (see design D4).
public func digitalPageStrokeIdsInsideBoundingPath(
  boundingPath: [DigitalInkPoint],
  strokes: [DigitalInkStroke]
) -> [String] {
  guard boundingPath.count >= 3 else { return [] }
  return strokes.compactMap { stroke in
    guard !stroke.points.isEmpty else { return nil }
    let insideCount = stroke.points.reduce(into: 0) { count, point in
      if digitalPagePointInsideBoundingPath(x: point.x, y: point.y, path: boundingPath) {
        count += 1
      }
    }
    return insideCount * 2 > stroke.points.count ? stroke.strokeId : nil
  }
}

/// `digitalPageStrokeIdsInsideBoundingPath` with a bounding-box prefilter:
/// strokes whose bounds miss the lasso's bounds are never converted or
/// tested, and points outside the lasso's bounds skip the polygon test.
/// `strokeIds`/`bounds` are index-aligned; `points(index)` supplies a
/// candidate's points on demand. Same membership rule (> 50% of points).
public func digitalPageStrokeIdsInsideBoundingPath(
  boundingPath: [DigitalInkPoint],
  strokeIds: [String],
  bounds: [CGRect],
  points: (Int) -> [DigitalInkPoint]
) -> [String] {
  guard boundingPath.count >= 3, let lasso = digitalPageBoundingPathRect(boundingPath) else { return [] }
  let lassoRect = CGRect(x: lasso.x, y: lasso.y, width: lasso.width, height: lasso.height)
  var members: [String] = []
  for index in strokeIds.indices where index < bounds.count {
    // Inclusive overlap test (a zero-width stroke on the lasso edge counts).
    let strokeBounds = bounds[index]
    guard !strokeBounds.isNull,
          strokeBounds.minX <= lassoRect.maxX, strokeBounds.maxX >= lassoRect.minX,
          strokeBounds.minY <= lassoRect.maxY, strokeBounds.maxY >= lassoRect.minY else { continue }
    let strokePoints = points(index)
    guard !strokePoints.isEmpty else { continue }
    var insideCount = 0
    for point in strokePoints
      where point.x >= lasso.x && point.x <= lasso.x + lasso.width
      && point.y >= lasso.y && point.y <= lasso.y + lasso.height
      && digitalPagePointInsideBoundingPath(x: point.x, y: point.y, path: boundingPath) {
      insideCount += 1
    }
    if insideCount * 2 > strokePoints.count { members.append(strokeIds[index]) }
  }
  return members
}

/// Simplify a raw lasso outline for storage/display: drop near-duplicate
/// points and cap the point count (same policy as stroke compaction).
public func digitalPageSimplifiedBoundingPath(
  _ points: [DigitalInkPoint],
  minimumPointDistance: Double = 3,
  maximumPointCount: Int = 128
) -> [DigitalInkPoint] {
  DigitalInkStroke(strokeId: "boundingPath", points: points)
    .simplified(minimumPointDistance: minimumPointDistance, maximumPointCount: maximumPointCount)
    .points
}

/// Axis-aligned bounds of a bounding path (used to crop the HTR snapshot).
public func digitalPageBoundingPathRect(_ path: [DigitalInkPoint]) -> (x: Double, y: Double, width: Double, height: Double)? {
  guard let first = path.first else { return nil }
  var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
  for point in path.dropFirst() {
    minX = min(minX, point.x)
    maxX = max(maxX, point.x)
    minY = min(minY, point.y)
    maxY = max(maxY, point.y)
  }
  return (x: minX, y: minY, width: maxX - minX, height: maxY - minY)
}

// MARK: - Region membership maintenance

public extension DigitalInkRegion {
  /// Region with erased strokes removed from membership (erasing a stroke
  /// removes it from any region — the fingerprint removal path).
  func removingStrokeIds(_ removed: Set<String>) -> DigitalInkRegion {
    guard strokeIds.contains(where: removed.contains) else { return self }
    var next = self
    next.strokeIds = strokeIds.filter { !removed.contains($0) }
    next.updatedAt = Date()
    return next
  }

  /// Region with additional member strokes (re-lasso / draw-while-active).
  func addingStrokeIds(_ added: [String]) -> DigitalInkRegion {
    let existing = Set(strokeIds)
    let new = added.filter { !existing.contains($0) }
    guard !new.isEmpty else { return self }
    var next = self
    next.strokeIds = strokeIds + new
    next.updatedAt = Date()
    return next
  }
}

// MARK: - Region recognition bookkeeping

public extension DigitalInkRegion {
  /// Fingerprint over current member text strokes — feeds the same
  /// `digitalPageRecognitionDecision` gate the grid cells use.
  func textStrokeFingerprint(strokeFingerprintById: [String: String]) -> String? {
    let fingerprints = Set(strokeIds.compactMap { strokeFingerprintById[$0] })
    return digitalPageTextStrokeFingerprint(fingerprints)
  }

  func applyingRecognition(
    text: String,
    generatedText: String?,
    textStrokeFingerprint: String?,
    at date: Date = Date()
  ) -> DigitalInkRegion {
    var next = self
    next.extractedText = text
    next.generatedText = generatedText?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true ? nil : generatedText
    next.recognitionStatus = .recognized
    next.recognitionPhase = nil
    next.recognitionError = nil
    next.lastRecognizedTextStrokeFingerprint = textStrokeFingerprint ?? lastRecognizedTextStrokeFingerprint
    next.updatedAt = date
    return next
  }

  func markingRecognitionFailed(_ message: String, at date: Date = Date()) -> DigitalInkRegion {
    var next = self
    next.recognitionStatus = .error
    next.recognitionPhase = nil
    next.recognitionError = message
    next.updatedAt = date
    return next
  }

  func settingRecognitionPhase(_ phase: HandwritingRecognitionPhase?, at date: Date = Date()) -> DigitalInkRegion {
    var next = self
    next.recognitionStatus = .recognizing
    next.recognitionPhase = phase
    next.recognitionError = nil
    next.updatedAt = date
    return next
  }

  /// Best available semantic text: normalized/generated first, raw HTR fallback.
  var semanticText: String {
    let generated = digitalPageSemanticText(generatedText ?? "")
    return generated.isEmpty ? digitalPageSemanticText(extractedText) : generated
  }
}

// MARK: - Group → row projection

/// Project freeform region groups onto `DigitalPaperRow`s so the existing
/// rows→TOML→task/note materialization pipeline (`paperRowTaskPatch` /
/// `paperRowNotePatch` on the TS side) runs unchanged. Grouping rule: regions
/// sharing a `groupId` form one object candidate; group order follows the
/// first appearance of each group in `regions`; `.sketch` regions never
/// project. `objectId`/`savedObjectFields` linkage survives via the stable
/// row id (= groupId) carried over from `existingRows`.
///
/// Rows that already link an object are never dropped: when every region of
/// a linked group is gone (erased, removed, or lost to a sync conflict) the
/// existing row is carried forward unchanged after the projected rows, so the
/// task/note keeps its `sourcePaperRowId` link and "Create objects" cannot
/// duplicate it. Only unlinked draft rows disappear with their regions.
public func digitalPageFreeformProjectedRows(
  regions: [DigitalInkRegion],
  existingRows: [DigitalPaperRow] = [],
  assigneeResolver: (String) -> String? = { _ in nil },
  currentDate: Date = Date(),
  calendar: Calendar = .current
) -> [DigitalPaperRow] {
  var groupOrder: [String] = []
  var regionsByGroup: [String: [DigitalInkRegion]] = [:]
  for region in regions where region.attribute != .sketch {
    if regionsByGroup[region.groupId] == nil {
      groupOrder.append(region.groupId)
      regionsByGroup[region.groupId] = []
    }
    regionsByGroup[region.groupId]?.append(region)
  }
  // A merged or conflicted sidecar can repeat a row id; keep the first.
  let existingById = Dictionary(existingRows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

  let projected = groupOrder.compactMap { groupId -> DigitalPaperRow? in
    guard let members = regionsByGroup[groupId], !members.isEmpty else { return nil }
    let rowType = members[0].groupType
    var cells: [DigitalPaperCellKey: HandwritingCell] = [:]
    var assigneeId: String?
    var urgent = false
    var dueDate: String?

    for attribute in DigitalRegionAttribute.allCases {
      guard let cellKey = attribute.projectedCellKey else { continue }
      if rowType == .note, cellKey != .title, cellKey != .body { continue }
      let attributeMembers = members.filter { $0.attribute == attribute }
      guard !attributeMembers.isEmpty else { continue }
      let extracted = attributeMembers.map(\.extractedText)
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
        .joined(separator: "\n")
      let generated = attributeMembers.compactMap(\.generatedText)
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
        .joined(separator: "\n")
      let status = attributeMembers.contains { $0.recognitionStatus == .error }
        ? HandwritingRecognitionStatus.error
        : (attributeMembers.contains { $0.recognitionStatus == .recognizing } ? .recognizing : .recognized)
      cells[cellKey] = HandwritingCell(
        recognizedText: extracted,
        generatedText: generated.isEmpty ? nil : generated,
        status: status,
        updatedAt: attributeMembers.map(\.updatedAt).max() ?? currentDate,
        lastRecognizedTextStrokeFingerprint: attributeMembers.count == 1
          ? attributeMembers[0].lastRecognizedTextStrokeFingerprint
          : nil
      )
      let semantic = attributeMembers.map(\.semanticText).filter { !$0.isEmpty }.joined(separator: "\n")
      switch attribute {
      case .assignee:
        assigneeId = assigneeResolver(semantic)
      case .dueDate:
        dueDate = digitalPageNormalizeDueDatePhrase(semantic, currentDate: currentDate, calendar: calendar).dueDate
      case .urgent:
        urgent = digitalPageUrgentValue(semantic)
      case .title, .body, .sketch:
        break
      }
    }
    guard !cells.isEmpty else { return nil }

    let existing = existingById[groupId]
    return DigitalPaperRow(
      id: groupId,
      type: rowType,
      objectId: existing?.objectId,
      height: existing?.height ?? 88,
      cells: cells,
      assigneeId: assigneeId,
      urgent: urgent,
      dueDate: dueDate,
      savedObjectFields: existing?.savedObjectFields
    )
  }
  var emittedIds = Set(projected.map(\.id))
  let orphanedLinkedRows = existingRows.filter { row in
    guard row.objectId != nil, !emittedIds.contains(row.id) else { return false }
    emittedIds.insert(row.id)
    return true
  }
  return projected + orphanedLinkedRows
}

// MARK: - Layout lock

/// Layout the native editor must open a paper in. An inked sidecar fixes the
/// layout (ink is never converted). Otherwise the panel's current layout
/// (`requestedLayout`, which includes an unsaved draft change) wins, then the
/// TOML `layout`, then an empty sidecar's layout, then grid. An empty sidecar
/// of the other layout (written by the wrong editor) is not authoritative.
public func digitalPaperEditorLayout(
  requestedLayout: DigitalPaperLayout?,
  metadataLayout: String?,
  sidecar: DigitalPaperInkDocument?
) -> DigitalPaperLayout {
  if let sidecar, sidecar.hasContent { return sidecar.layout }
  if let requestedLayout { return requestedLayout }
  if let metadataLayout { return DigitalPaperLayout(rawValue: metadataLayout) ?? .grid }
  return sidecar?.layout ?? .grid
}

// MARK: - Region undo

/// Everything `digitalPageRemovingRegion` took out, so undo can put it back
/// exactly where it was.
public struct DigitalPaperRegionRemoval: Equatable, Sendable {
  public var region: DigitalInkRegion
  public var regionIndex: Int
  /// The group's unlinked draft row, dropped with its last region.
  public var droppedRow: DigitalPaperRow?
  public var rowIndex: Int?
}

/// Remove region `id`. When it was its group's last region and the group's
/// row never materialized an object, the draft row goes too; a linked row
/// stays so the object link survives. Nil when there is no such region.
public func digitalPageRemovingRegion(
  id: String,
  regions: inout [DigitalInkRegion],
  rows: inout [DigitalPaperRow]
) -> DigitalPaperRegionRemoval? {
  guard let index = regions.firstIndex(where: { $0.id == id }) else { return nil }
  let removed = regions.remove(at: index)
  var removal = DigitalPaperRegionRemoval(region: removed, regionIndex: index)
  if !regions.contains(where: { $0.groupId == removed.groupId }),
     let rowIndex = rows.firstIndex(where: { $0.id == removed.groupId }),
     rows[rowIndex].objectId == nil {
    removal.droppedRow = rows.remove(at: rowIndex)
    removal.rowIndex = rowIndex
  }
  return removal
}

/// Undo a removal (idempotent: a region or row already present is kept).
public func digitalPageRestoringRegion(
  _ removal: DigitalPaperRegionRemoval,
  regions: inout [DigitalInkRegion],
  rows: inout [DigitalPaperRow]
) {
  if !regions.contains(where: { $0.id == removal.region.id }) {
    regions.insert(removal.region, at: min(removal.regionIndex, regions.count))
  }
  if let row = removal.droppedRow, !rows.contains(where: { $0.id == row.id }) {
    rows.insert(row, at: min(removal.rowIndex ?? rows.count, rows.count))
  }
}
