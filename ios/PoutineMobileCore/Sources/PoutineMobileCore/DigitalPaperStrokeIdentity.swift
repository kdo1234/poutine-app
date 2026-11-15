import Foundation

// Stable freeform stroke ids.
//
// Regions store member strokes by id. The ids used to be a fingerprint over
// stroke position, bounds and color, so a lasso move or recolor produced "new"
// strokes, pruned them from their regions and dropped the regions (audit
// P-H1). The editor now keeps a side table from a transform- and
// color-invariant identity key (PencilKit path creation date + untransformed
// path samples) to a stable id, persisted per stroke in the sidecar.

/// One live stroke as the editor observes it.
public struct DigitalPaperStrokeObservation: Equatable, Sendable {
  /// Invariant under transform (lasso move/scale/rotate) and ink color.
  public var identityKey: String

  public init(identityKey: String) {
    self.identityKey = identityKey
  }
}

public struct DigitalPaperStrokeResolution: Equatable, Sendable {
  /// Stable id per observed stroke, index-aligned with the observations.
  public var ids: [String]
  /// Indices of strokes whose id was minted since the last acknowledging
  /// resolve (freshly drawn or pasted). Undo restoring an erased stroke
  /// reuses its id and is not new.
  public var newlyMintedIndices: [Int]

  public init(ids: [String], newlyMintedIndices: [Int]) {
    self.ids = ids
    self.newlyMintedIndices = newlyMintedIndices
  }
}

public struct DigitalPaperStrokeIdentityTable: Sendable {
  /// Ids per identity key, in first-seen order. Entries are never removed so
  /// an erased stroke brought back by undo keeps its id. Duplicate keys
  /// (copy/paste) take successive entries.
  private var idsByKey: [String: [String]] = [:]
  /// Ids minted but not yet acknowledged by the drawing-change handler, so a
  /// stroke first resolved by another pass (recognition, autosave) is still
  /// reported as new when the change is processed.
  private var unacknowledgedIds = Set<String>()

  public init() {}

  /// Seed from persisted sidecar strokes that carry an `identityKey`. A stroke
  /// whose id is only a fingerprint is not matched: stable ids are the only
  /// membership key, and an old sidecar is not rewritten into one.
  public init(persisted strokes: [DigitalInkStroke]) {
    for stroke in strokes {
      guard let key = stroke.identityKey else { continue }
      idsByKey[key, default: []].append(stroke.strokeId)
    }
  }

  /// Resolve stable ids for the observed strokes. Pass
  /// `acknowledgingNewStrokes: false` from passes that only read the drawing;
  /// the drawing-change handler acknowledges.
  public mutating func resolve(
    _ observations: [DigitalPaperStrokeObservation],
    acknowledgingNewStrokes: Bool = true,
    makeId: () -> String = { "stroke_" + UUID().uuidString.lowercased() }
  ) -> DigitalPaperStrokeResolution {
    var occurrence: [String: Int] = [:]
    var ids: [String] = []
    var minted: [Int] = []
    ids.reserveCapacity(observations.count)
    for (index, observation) in observations.enumerated() {
      let key = observation.identityKey
      let nth = occurrence[key, default: 0]
      occurrence[key] = nth + 1
      if let known = idsByKey[key], nth < known.count {
        ids.append(known[nth])
        if unacknowledgedIds.contains(known[nth]) { minted.append(index) }
        continue
      }
      let id = makeId()
      idsByKey[key, default: []].append(id)
      ids.append(id)
      unacknowledgedIds.insert(id)
      minted.append(index)
    }
    if acknowledgingNewStrokes { unacknowledgedIds.removeAll() }
    return DigitalPaperStrokeResolution(ids: ids, newlyMintedIndices: minted)
  }
}

/// Regions with strokes that are no longer in the drawing removed from their
/// membership; non-sketch regions left with no strokes are dropped (their
/// linked rows survive through `digitalPageFreeformProjectedRows`).
public func digitalPageRegionsPruningMissingStrokes(
  _ regions: [DigitalInkRegion],
  liveStrokeIds: Set<String>
) -> [DigitalInkRegion] {
  regions
    .map { region in
      let missing = Set(region.strokeIds).subtracting(liveStrokeIds)
      return missing.isEmpty ? region : region.removingStrokeIds(missing)
    }
    .filter { !$0.strokeIds.isEmpty || $0.attribute == .sketch }
}

/// Index of the stroke an armed "Make region" capture should consume as its
/// lasso outline, or nil. Only a single freshly drawn pencil stroke counts:
/// the drawing grew by exactly one stroke, that stroke was never seen before
/// (so not an undo restore, a lasso move or a recolor), and a pencil touch
/// happened since the last change (so not a paste). Anything else must stay
/// ink; consuming it deleted the user's strokes.
public func digitalPageCaptureOutlineIndex(
  previousStrokeCount: Int,
  resolution: DigitalPaperStrokeResolution,
  inkTouchSinceLastChange: Bool
) -> Int? {
  guard inkTouchSinceLastChange,
        resolution.ids.count == previousStrokeCount + 1,
        resolution.newlyMintedIndices.count == 1 else { return nil }
  return resolution.newlyMintedIndices[0]
}
