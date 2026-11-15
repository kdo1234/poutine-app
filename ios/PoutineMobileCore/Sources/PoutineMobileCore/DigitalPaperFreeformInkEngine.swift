import CoreGraphics
import Foundation

// Incremental freeform-ink bookkeeping (P1, audit voice-drawing-paper.md
// P-H3). The editor feeds one snapshot per live stroke per drawing change —
// built from `DigitalPaperStrokeCache`, so an unchanged stroke costs a hash
// lookup — and everything expensive after that (region pruning, outline
// moves, HTR scheduling, overlay updates) only touches the strokes and
// regions the change actually affected. UIKit-free so it is unit-testable.

/// One live stroke as the freeform editor observes it.
public struct DigitalPaperFreeformStrokeSnapshot: Equatable, Sendable {
  /// Transform- and color-invariant key (`digitalPageStrokeIdentityKey`).
  public var identityKey: String
  /// The stroke's lasso transform.
  public var transform: CGAffineTransform
  /// Render bounds in canvas coordinates (transform applied).
  public var bounds: CGRect

  public init(identityKey: String, transform: CGAffineTransform = .identity, bounds: CGRect) {
    self.identityKey = identityKey
    self.transform = transform
    self.bounds = bounds
  }
}

// MARK: - Tracker

/// What one drawing change touched, relative to the previous update.
public struct DigitalPaperFreeformInkChange: Equatable, Sendable {
  /// Stable id per live stroke, index-aligned with the snapshots.
  public var ids: [String] = []
  /// Indices of strokes minted since the last acknowledging update.
  public var newlyMintedIndices: [Int] = []
  public var addedIds: Set<String> = []
  public var removedIds: Set<String> = []
  /// Strokes still present whose transform changed (lasso move, scale,
  /// rotate), with the delta: `new = old.concatenating(delta)`.
  public var movedDeltas: [String: CGAffineTransform] = [:]
  /// Union of the bounds of added and moved strokes — where the ink may have
  /// grown the content.
  public var grownBounds: CGRect = .null

  public init() {}

  public var isEmpty: Bool {
    addedIds.isEmpty && removedIds.isEmpty && movedDeltas.isEmpty
  }

  /// The identity-table view (`digitalPageCaptureOutlineIndex` input).
  public var resolution: DigitalPaperStrokeResolution {
    DigitalPaperStrokeResolution(ids: ids, newlyMintedIndices: newlyMintedIndices)
  }
}

/// Stable stroke ids plus per-stroke placement for the live drawing. One
/// `update` per drawing change is O(strokes) hash lookups over cached
/// snapshots; everything downstream works from the returned change.
public struct DigitalPaperFreeformInkTracker: Sendable {
  public private(set) var identityTable: DigitalPaperStrokeIdentityTable
  /// Ids / identity keys of the live strokes, index-aligned with the drawing.
  public private(set) var liveIds: [String] = []
  public private(set) var liveIdentityKeys: [String] = []
  /// Render bounds of the live strokes, index-aligned with `liveIds`.
  public private(set) var liveBounds: [CGRect] = []
  private var placements: [String: Placement] = [:]

  private struct Placement: Equatable {
    var transform: CGAffineTransform
    var bounds: CGRect
  }

  public init(identityTable: DigitalPaperStrokeIdentityTable = DigitalPaperStrokeIdentityTable()) {
    self.identityTable = identityTable
  }

  public mutating func update(
    _ snapshots: [DigitalPaperFreeformStrokeSnapshot],
    acknowledgingNewStrokes: Bool = true,
    makeId: () -> String = { "stroke_" + UUID().uuidString.lowercased() }
  ) -> DigitalPaperFreeformInkChange {
    let resolution = identityTable.resolve(
      snapshots.map { DigitalPaperStrokeObservation(identityKey: $0.identityKey) },
      acknowledgingNewStrokes: acknowledgingNewStrokes,
      makeId: makeId
    )
    var change = DigitalPaperFreeformInkChange()
    change.ids = resolution.ids
    change.newlyMintedIndices = resolution.newlyMintedIndices
    var next: [String: Placement] = [:]
    next.reserveCapacity(snapshots.count)
    for (id, snapshot) in zip(resolution.ids, snapshots) {
      let placement = Placement(transform: snapshot.transform, bounds: snapshot.bounds)
      next[id] = placement
      if let previous = placements[id] {
        guard previous.transform != snapshot.transform else { continue }
        change.movedDeltas[id] = previous.transform.inverted().concatenating(snapshot.transform)
      } else {
        change.addedIds.insert(id)
      }
      change.grownBounds = change.grownBounds.union(snapshot.bounds)
    }
    if next.count != placements.count || !change.addedIds.isEmpty {
      for id in placements.keys where next[id] == nil {
        change.removedIds.insert(id)
      }
    }
    placements = next
    liveIds = resolution.ids
    liveIdentityKeys = snapshots.map(\.identityKey)
    liveBounds = snapshots.map(\.bounds)
    return change
  }

  public func isLive(_ id: String) -> Bool {
    placements[id] != nil
  }

  /// Union of the live bounds of `ids` (null when none is live).
  public func bounds(of ids: some Sequence<String>) -> CGRect {
    ids.reduce(CGRect.null) { union, id in
      placements[id].map { union.union($0.bounds) } ?? union
    }
  }

  /// Union of every live stroke's bounds (O(strokes); load time only).
  public var inkBounds: CGRect {
    placements.values.reduce(CGRect.null) { $0.union($1.bounds) }
  }
}

// MARK: - Region upkeep

/// Stroke id → ids of the regions that list it.
public struct DigitalPaperRegionStrokeIndex: Sendable {
  private var regionIdsByStrokeId: [String: Set<String>] = [:]

  public init(regions: [DigitalInkRegion]) {
    for region in regions {
      for strokeId in region.strokeIds {
        regionIdsByStrokeId[strokeId, default: []].insert(region.id)
      }
    }
  }

  public func regionIds(touching strokeIds: some Sequence<String>) -> Set<String> {
    var result = Set<String>()
    for strokeId in strokeIds {
      if let ids = regionIdsByStrokeId[strokeId] { result.formUnion(ids) }
    }
    return result
  }
}

public struct DigitalPaperFreeformRegionUpdate: Equatable, Sendable {
  public var regions: [DigitalInkRegion]
  /// Regions that lost member strokes (HTR must re-check them).
  public var membershipChangedRegionIds: Set<String> = []
  /// Regions whose outline moved with their ink.
  public var movedRegionIds: Set<String> = []
  /// Non-sketch regions dropped because none of their strokes is left.
  public var droppedRegionIds: Set<String> = []

  public var hasChanges: Bool {
    !membershipChangedRegionIds.isEmpty || !movedRegionIds.isEmpty || !droppedRegionIds.isEmpty
  }
}

/// Apply one drawing change to the regions, visiting only regions that own a
/// removed or moved stroke. Erased strokes leave their regions (a non-sketch
/// region left empty is dropped — `digitalPageRegionsPruningMissingStrokes`
/// semantics); when every remaining member of a region moved by the same
/// delta (a lasso move of the region's ink) its outline moves too. A partial
/// move keeps the outline where it was drawn; membership never changes on a
/// move, so moving ink never re-runs HTR.
public func digitalPageFreeformRegionsApplying(
  _ change: DigitalPaperFreeformInkChange,
  to regions: [DigitalInkRegion],
  index: DigitalPaperRegionStrokeIndex,
  date: Date = Date()
) -> DigitalPaperFreeformRegionUpdate {
  var update = DigitalPaperFreeformRegionUpdate(regions: regions)
  let affected = index.regionIds(touching: change.removedIds).union(index.regionIds(touching: change.movedDeltas.keys))
  guard !affected.isEmpty else { return update }
  var next: [DigitalInkRegion] = []
  next.reserveCapacity(regions.count)
  for region in regions {
    guard affected.contains(region.id) else {
      next.append(region)
      continue
    }
    var current = region
    if current.strokeIds.contains(where: change.removedIds.contains) {
      current = current.removingStrokeIds(change.removedIds)
      current.updatedAt = date
      if current.strokeIds.isEmpty, current.attribute != .sketch {
        update.droppedRegionIds.insert(region.id)
        continue
      }
      update.membershipChangedRegionIds.insert(region.id)
    }
    if let delta = digitalPageCommonDelta(of: current.strokeIds, in: change.movedDeltas) {
      current.boundingPath = current.boundingPath.map { point in
        let moved = CGPoint(x: point.x, y: point.y).applying(delta)
        var next = point
        next.x = Double(moved.x)
        next.y = Double(moved.y)
        return next
      }
      current.updatedAt = date
      update.movedRegionIds.insert(region.id)
    }
    next.append(current)
  }
  update.regions = next
  return update
}

/// The delta every one of `strokeIds` moved by, when they all moved by the
/// same one (within 0.01 pt / 0.0001 scale); nil otherwise.
func digitalPageCommonDelta(of strokeIds: [String], in deltas: [String: CGAffineTransform]) -> CGAffineTransform? {
  guard let firstId = strokeIds.first, let first = deltas[firstId] else { return nil }
  for strokeId in strokeIds.dropFirst() {
    guard let delta = deltas[strokeId],
          abs(delta.a - first.a) < 0.0001, abs(delta.b - first.b) < 0.0001,
          abs(delta.c - first.c) < 0.0001, abs(delta.d - first.d) < 0.0001,
          abs(delta.tx - first.tx) < 0.01, abs(delta.ty - first.ty) < 0.01
    else { return nil }
  }
  return first
}

// MARK: - Dirty-flag autosave

/// What the editor's autosave must write, if anything. The repeating timer
/// used to re-encode and rewrite the whole sidecar (plus the `.pkdrawing` and
/// a `paperSaved` event with every stroke point) every 3 s even when nothing
/// had changed; now a save happens only after an edit, and the thumbnail is
/// re-rendered only on a final save after the ink changed.
public struct DigitalPaperAutosaveState: Equatable, Sendable {
  public struct PendingSave: Equatable, Sendable {
    public var generation: Int
    public var inkGeneration: Int
    /// Write the `.pkdrawing` + sidecar and emit `paperSaved`.
    public var writeSidecar: Bool
    /// Re-render `paper/<id>.thumb.webp` (final saves only).
    public var writeThumbnail: Bool
  }

  private var generation = 0
  private var savedGeneration = 0
  private var inkGeneration = 0
  private var thumbnailInkGeneration: Int

  /// `thumbnailExists: false` makes the first final save render one.
  public init(thumbnailExists: Bool) {
    thumbnailInkGeneration = thumbnailExists ? 0 : -1
  }

  public var isDirty: Bool { generation != savedGeneration }

  /// Record an edit; `ink` when strokes changed (not just regions/rows).
  public mutating func markDirty(ink: Bool) {
    generation += 1
    if ink { inkGeneration += 1 }
  }

  public func pendingSave(final: Bool) -> PendingSave? {
    let writeSidecar = isDirty
    let writeThumbnail = final && thumbnailInkGeneration != inkGeneration
    guard writeSidecar || writeThumbnail else { return nil }
    return PendingSave(generation: generation, inkGeneration: inkGeneration, writeSidecar: writeSidecar, writeThumbnail: writeThumbnail)
  }

  /// Call after `save` succeeded. Edits made while it was in flight keep the
  /// state dirty.
  public mutating func didSave(_ save: PendingSave) {
    if save.writeSidecar { savedGeneration = max(savedGeneration, save.generation) }
    if save.writeThumbnail { thumbnailInkGeneration = save.inkGeneration }
  }
}

public struct DigitalPaperThumbnailPlan: Equatable, Sendable {
  /// Canvas rect to render (ink bounds plus an 8 pt margin).
  public var rect: CGRect
  /// Render scale capping the long side at the plan's pixel budget (≤ 1).
  public var scale: Double
}

/// Thumbnail render rect/scale for ink with `inkBounds`; nil for no ink.
public func digitalPageThumbnailRenderPlan(inkBounds: CGRect, maxPixelLength: Double = 512) -> DigitalPaperThumbnailPlan? {
  guard !inkBounds.isNull, !inkBounds.isInfinite, inkBounds.width > 0 || inkBounds.height > 0 else { return nil }
  let rect = inkBounds.insetBy(dx: -8, dy: -8)
  let longSide = Double(max(rect.width, rect.height))
  return DigitalPaperThumbnailPlan(rect: rect, scale: min(1, maxPixelLength / longSide))
}

// MARK: - Region overlay

public enum DigitalPaperRegionOverlayAccent: String, Equatable, Sendable {
  case task
  case note
  case sketch
  case error
}

/// What the overlay draws for one region: its outline and its chip label.
/// The editor keeps one shape layer per region and re-lays out only the
/// items `digitalPageRegionOverlayDiff` reports (the old overlay repainted a
/// full-content bitmap — ~92 MB at 2× — after every drawing change).
public struct DigitalPaperRegionOverlayItem: Equatable, Sendable {
  public var id: String
  public var outline: [CGPoint]
  public var accent: DigitalPaperRegionOverlayAccent
  public var label: String
}

/// "Task title", "Note body", "Sketch", … (overlay chips, Regions list).
public func digitalPageRegionAccentLabel(_ region: DigitalInkRegion) -> String {
  let kind = region.attribute == .sketch ? "Sketch" : (region.groupType == .note ? "Note" : "Task")
  let attribute: String
  switch region.attribute {
  case .title: attribute = "title"
  case .body: attribute = "body"
  case .assignee: attribute = "assignee"
  case .dueDate: attribute = "due"
  case .urgent: attribute = "urgent"
  case .sketch: attribute = ""
  }
  return attribute.isEmpty ? kind : "\(kind) \(attribute)"
}

public func digitalPageRegionOverlayItems(regions: [DigitalInkRegion], rows: [DigitalPaperRow]) -> [DigitalPaperRegionOverlayItem] {
  let linkedRowIds = Set(rows.filter { $0.objectId != nil }.map(\.id))
  return regions.map { region in
    let accent: DigitalPaperRegionOverlayAccent
    if region.recognitionStatus == .error {
      accent = .error
    } else if region.attribute == .sketch {
      accent = .sketch
    } else {
      accent = region.groupType == .note ? .note : .task
    }
    var label = digitalPageRegionAccentLabel(region)
    switch region.recognitionStatus {
    case .recognizing:
      label += " · …"
    case .recognized:
      let text = region.semanticText
      if !text.isEmpty { label += " · \(String(text.prefix(18)))" }
    case .error:
      label += " · !"
    case .idle:
      break
    }
    if linkedRowIds.contains(region.groupId) {
      label += " ✓"
    }
    return DigitalPaperRegionOverlayItem(
      id: region.id,
      outline: region.boundingPath.map { CGPoint(x: $0.x, y: $0.y) },
      accent: accent,
      label: label
    )
  }
}

public struct DigitalPaperRegionOverlayDiff: Equatable, Sendable {
  /// New or changed items, in display order.
  public var upserted: [DigitalPaperRegionOverlayItem] = []
  /// Ids no longer shown, sorted.
  public var removedIds: [String] = []
}

public func digitalPageRegionOverlayDiff(
  previous: [String: DigitalPaperRegionOverlayItem],
  next: [DigitalPaperRegionOverlayItem]
) -> DigitalPaperRegionOverlayDiff {
  var diff = DigitalPaperRegionOverlayDiff()
  var nextIds = Set<String>()
  for item in next {
    nextIds.insert(item.id)
    if previous[item.id] != item { diff.upserted.append(item) }
  }
  diff.removedIds = previous.keys.filter { !nextIds.contains($0) }.sorted()
  return diff
}

// MARK: - Recognition tasks

/// Per-region recognition tasks for one editor session. Starting a region's
/// recognition cancels the one already running for it; `close()` (editor
/// dismissed) cancels everything and refuses new work, so a Vision/MLX result
/// that arrives after the editor closed can no longer rewrite the sidecar.
@MainActor
public final class DigitalPaperRecognitionTaskRegistry<Key: Hashable & Sendable> {
  private var tasks: [Key: (token: UUID, task: Task<Void, Never>)] = [:]
  public private(set) var isClosed = false

  public init() {}

  public var activeCount: Int { tasks.count }

  public func task(for key: Key) -> Task<Void, Never>? {
    tasks[key]?.task
  }

  /// Start `operation` as `key`'s recognition. Returns false (and runs
  /// nothing) once the registry is closed.
  @discardableResult
  public func start(_ key: Key, _ operation: @escaping @MainActor @Sendable () async -> Void) -> Bool {
    guard !isClosed else { return false }
    tasks[key]?.task.cancel()
    let token = UUID()
    let task = Task { @MainActor [weak self] in
      await operation()
      self?.finish(key, token: token)
    }
    tasks[key] = (token, task)
    return true
  }

  /// Whether `key` still has a running recognition (not cancelled/replaced).
  public func isRunning(_ key: Key) -> Bool {
    tasks[key].map { !$0.task.isCancelled } ?? false
  }

  public func cancel(_ key: Key) {
    tasks.removeValue(forKey: key)?.task.cancel()
  }

  public func close() {
    isClosed = true
    let running = tasks
    tasks.removeAll()
    for entry in running.values {
      entry.task.cancel()
    }
  }

  private func finish(_ key: Key, token: UUID) {
    if tasks[key]?.token == token {
      tasks[key] = nil
    }
  }
}
