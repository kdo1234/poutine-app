import Foundation
import PoutineSyncCore
import PoutineFileProtection

public enum StructuredMergeResult: Equatable, Sendable {
  case merged([String: String])
  case conflicted([ConflictRecord])
}

public enum WorkspaceObjectTextMergeResult: Equatable, Sendable {
  case merged(String)
  case conflicted([ConflictRecord])
}

/// The sync resolver's merge calls (SYNC-2): every decision is the ONE merge engine's
/// (`MergeEngine`, the TypeScript engine run through JavaScriptCore); this type only turns its
/// results into the `ConflictRecord`s the git plumbing and the conflict inbox use.
public enum PoutineConflictResolver {
  /// Stands for "the merge bases disagree on this field" in a structured virtual base
  /// (`StructuredVirtualBase`), as the engine writes it (`unknownVirtualBaseValue` in
  /// src/domain/vaultFileMerge.ts): never equal to a real value, so the outer merge treats the
  /// field as changed on both sides.
  static let unknownVirtualBaseValue = "\u{2063}poutine: merge bases disagree\u{2063}"

  /// Merge two flat maps of raw TOML value texts (`external.etag` → `"e1"`) by the kind's
  /// policy. A merged value one side held keeps that side's text.
  public static func mergeStructuredFields(
    path: String,
    objectType: String,
    base: [String: String],
    ours: [String: String],
    theirs: [String: String],
    resolutionFor: ((_ field: String, _ local: String?, _ remote: String?) -> String?)? = nil
  ) -> StructuredMergeResult {
    guard let result = MergeEngine.shared.mergeFieldMaps(path: path, base: base, ours: ours, theirs: theirs, resolutionFor: resolutionFor) else {
      return .conflicted([ConflictRecord(id: path, path: path, objectType: objectType)])
    }
    if result.conflicts.isEmpty { return .merged(result.merged) }
    return .conflicted(result.conflicts.map { field in
      ConflictRecord(
        id: "\(path)#\(field.field)", path: path, objectType: objectType, field: field.field,
        baseValue: field.base, localValue: field.ours, remoteValue: field.theirs,
        localUpdatedAt: ours["updatedAt"], remoteUpdatedAt: theirs["updatedAt"]
      )
    })
  }

  /// Merge one object file. Field conflicts become one record per field (a Markdown body as
  /// `$body`); a file the engine can't merge field by field is one whole-object record.
  public static func mergeWorkspaceObject(
    path: String,
    objectType: String,
    base: String,
    ours: String,
    theirs: String,
    resolutionFor: ((_ field: String, _ local: String?, _ remote: String?) -> String?)? = nil
  ) -> WorkspaceObjectTextMergeResult {
    switch MergeEngine.shared.mergeVaultFile(path: path, base: base, ours: ours, theirs: theirs, resolutionFor: resolutionFor) {
    case .merged(let text):
      return .merged(text)
    case .conflicted(let conflict):
      return .conflicted(records(for: conflict, path: path, objectType: objectType, base: base, ours: ours, theirs: theirs))
    }
  }

  /// Virtual merge base for criss-cross histories (`StructuredVirtualBase`): the structured
  /// merge of two bases in which a field they disagree on holds `unknownVirtualBaseValue`. Nil
  /// when the object can't be merged field by field (the caller keeps libgit2's base).
  static func virtualBaseMerge(path: String, base: String, ours: String, theirs: String) -> String? {
    guard case .merged(let text) = MergeEngine.shared.mergeVaultFile(path: path, base: base, ours: ours, theirs: theirs, virtualBase: true) else { return nil }
    return text
  }

  static func records(for conflict: MergeEngine.Conflict, path: String, objectType: String, base: String?, ours: String, theirs: String) -> [ConflictRecord] {
    if conflict.wholeFile {
      // One whole-object record (no field) holding each side's whole file, a Markdown object's
      // too: keeping a side writes that file. (Older builds named a Markdown one `$body` while
      // holding whole files; such an entry no longer matches the body it names, so resolving it
      // is refused as stale and the next sync's merge replaces it.)
      return [ConflictRecord.wholeFile(id: path, path: path, objectType: objectType, base: base.map { Data($0.utf8) }, local: Data(ours.utf8), remote: Data(theirs.utf8))]
    }
    return conflict.fields.map { field in
      if field.body {
        return ConflictRecord(id: "\(path)#$body", path: path, objectType: objectType, field: "$body", baseValue: field.base, localValue: field.ours, remoteValue: field.theirs, reason: field.reason)
      }
      return ConflictRecord(
        id: "\(path)#\(field.field)", path: path, objectType: objectType, field: field.field,
        baseValue: field.base, localValue: field.ours, remoteValue: field.theirs,
        localUpdatedAt: conflict.oursUpdatedAt, remoteUpdatedAt: conflict.theirsUpdatedAt, reason: field.reason
      )
    }
  }

  public static func conflictCopyPath(originalPath: String, remoteDeviceId: String) -> String {
    let url = URL(fileURLWithPath: originalPath)
    let base = url.deletingPathExtension().path
    let ext = url.pathExtension
    let suffix = "_conflict_\(remoteDeviceId)"
    return ext.isEmpty ? "\(base)\(suffix)" : "\(base)\(suffix).\(ext)"
  }
}

public struct StructuredPoutineGitConflictResolver: PoutineGitConflictResolving {
  private let engine: MergeEngine
  /// Tests only: runs with a conflict's path just before the resolver writes it.
  private let beforeWrite: (@Sendable (String) throws -> Void)?

  public init() {
    engine = .shared
    beforeWrite = nil
  }

  init(engine: MergeEngine = .shared, beforeWrite: (@Sendable (String) throws -> Void)? = nil) {
    self.engine = engine
    self.beforeWrite = beforeWrite
  }

  public func resolveConflicts(repoPath: URL, branch: String, nativeConflicts: [ConflictRecord]) async throws -> ConflictResolverResult {
    var written: [String: String] = [:]
    // Pass 1: union-merge the resolution store FIRST, so the object merges below
    // consult the COMBINED store. Both peers thus see the same (at,deviceId)-winning
    // records and apply the same decision → concurrent resolutions converge. The
    // store file itself never enters the inbox.
    // A side that isn't a readable store (or a side that deleted the file) is never read as an
    // empty store and saved over the other's records (STORE-4): the file stays a whole-file
    // conflict for the user.
    var storeConflicts: [ConflictRecord] = []
    for conflict in nativeConflicts where conflict.path == ConflictResolutionStore.relativePath {
      guard let local = conflict.localValue.flatMap({ ConflictResolutionStore.decode(Data($0.utf8)) }),
            let remote = conflict.remoteValue.flatMap({ ConflictResolutionStore.decode(Data($0.utf8)) }) else {
        storeConflicts.append(conflict)
        continue
      }
      // A store saved since the merge left this device's side (a resolution the user made just
      // now) is kept: the store stays a conflict, and the save a local edit.
      var savedBytes: Data?
      guard try writesOverLocalSide(of: conflict, in: repoPath, { savedBytes = try ConflictResolutionStore.merged(local, remote).save(repoPath: repoPath) }) else {
        storeConflicts.append(conflict)
        continue
      }
      written[conflict.path] = PendingMergeFiles.digest(of: savedBytes)
    }
    // Only consulted here, never saved: a store this device can't read applies no recorded
    // resolution (the conflicts surface instead), and is left on disk as it is.
    let resolutionStore = (SurfacedSyncFailure.optional("git.conflict_resolver.call_144", { try ConflictResolutionStore.load(repoPath: repoPath) })) ?? ConflictResolutionStore()
    let auditDeviceId = auditDeviceId(from: branch)

    // Pass 2: resolve file conflicts through the merge engine, consulting the merged store.
    var unresolved: [ConflictRecord] = storeConflicts
    for conflict in nativeConflicts {
      if conflict.path == ConflictResolutionStore.relativePath { continue }
      // A whole file the user already resolved (keep local, keep remote, an edited file):
      // the recorded side, keyed by content like a field's, so a merge that runs again before
      // the resolution's merge commit (and the peer's own merge) settles it the same way.
      if let applied = try applyRecordedWholeFileResolution(conflict, store: resolutionStore, repoPath: repoPath) {
        guard case .wrote(let appliedBytes) = applied else {
          unresolved.append(conflict)
          continue
        }
        written[conflict.path] = PendingMergeFiles.digest(of: appliedBytes)
        // The hashes are of the bytes on each side, so a binary file's resolution is audited
        // too (its sides have no text); a kept deletion has no after hash.
        ConflictResolutionAudit.log(
          repoPath: repoPath, objectPath: conflict.path, field: nil,
          decision: "resolution-applied", deviceId: auditDeviceId,
          beforeHash: ConflictResolutionAudit.contentHash(conflict.localSide?.bytes ?? conflict.localValue.map { Data($0.utf8) }),
          afterHash: ConflictResolutionAudit.contentHash(appliedBytes)
        )
        continue
      }
      guard canMerge(conflict), let localValue = conflict.localValue, let remoteValue = conflict.remoteValue else {
        unresolved.append(conflict)
        continue
      }
      let objectPath = conflict.path
      let resolutionFor: MergeEngine.Resolver = { field, local, remote in
        let key = ConflictResolutionStore.key(objectPath: objectPath, field: field, local: local, remote: remote)
        return resolutionStore.record(forKey: key)?.resolvedValue
      }
      // An add/add conflict (both devices created the file with no common ancestor, e.g. seed
      // objects after a fresh pair, or a device joining a vault) has no base: the engine merges
      // it against an empty base, so identical fields merge and only divergent ones conflict.
      let isSettings = conflict.path == VaultIdentity.settingsRelativePath
      let result = engine.mergeVaultFile(path: conflict.path, base: conflict.baseValue, ours: localValue, theirs: remoteValue, resolutionFor: isSettings ? nil : resolutionFor)
      switch result {
      case .merged(let text):
        guard let wrote = try write(text, over: conflict, in: repoPath) else {
          unresolved.append(conflict)
          continue
        }
        written[conflict.path] = wrote
        // B6: every AUTO-merge is audited too (not just manual inbox resolutions), so
        // convergence bugs are reconstructable from one log.
        ConflictResolutionAudit.log(
          repoPath: repoPath, objectPath: conflict.path, field: nil,
          decision: "auto-merge", deviceId: auditDeviceId,
          beforeHash: ConflictResolutionAudit.contentHash(Data(localValue.utf8)),
          afterHash: ConflictResolutionAudit.contentHash(Data(text.utf8))
        )
      case .conflicted(let engineConflict):
        if isSettings {
          // A key both sides changed differently: the whole settings file surfaces.
          unresolved.append(conflict)
          continue
        }
        // Keep the peer's edits to the object's OTHER fields: the working copy holds the
        // partial merge (conflicting fields at our value), so resolving the field — either
        // way — commits them instead of recording them as reverted.
        if !engineConflict.wholeFile, let partial = engineConflict.partial,
           !partial.unicodeScalars.elementsEqual(localValue.unicodeScalars) {
          // Not written over a save: the field records would hold a working copy without the
          // peer's other edits, so the whole file is the conflict.
          guard let wrote = try write(partial, over: conflict, in: repoPath) else {
            unresolved.append(conflict)
            continue
          }
          written[conflict.path] = wrote
        }
        let conflicts = PoutineConflictResolver.records(
          for: engineConflict, path: conflict.path, objectType: conflict.objectType,
          base: conflict.baseValue ?? "", ours: localValue, theirs: remoteValue
        )
        // B6: also record that a conflict was surfaced (not silently dropped).
        for surfaced in conflicts {
          ConflictResolutionAudit.log(
            repoPath: repoPath, objectPath: surfaced.path, field: surfaced.field,
            decision: "conflict-surfaced", deviceId: auditDeviceId,
            beforeHash: ConflictResolutionAudit.contentHash(surfaced.localValue.map { Data($0.utf8) }),
            afterHash: ConflictResolutionAudit.contentHash(surfaced.remoteValue.map { Data($0.utf8) })
          )
        }
        unresolved.append(contentsOf: conflicts)
      }
    }
    return ConflictResolverResult(unresolved: unresolved, written: written)
  }

  /// The recorded whole-file resolution of this conflict's two sides (keyed by their blob
  /// OIDs, SY1), written to the working copy: the kept side's bytes, or no file when the kept
  /// side is a deletion (`deleted: true`, never a nil value). Nil when none is recorded or its
  /// bytes aren't at hand (the conflict surfaces). Only a whole-file record (no field)
  /// matches: a field's resolution is the engine's to apply.
  private func applyRecordedWholeFileResolution(_ conflict: ConflictRecord, store: ConflictResolutionStore, repoPath: URL) throws -> AppliedWholeFileResolution? {
    guard conflict.field == nil, let key = conflict.resolutionKey,
          let record = store.record(forKey: key), record.field == nil, let kept = record.resolvedSide else { return nil }
    var bytes: Data?
    if !kept.deleted {
      let sideBytes = [conflict.localSide, conflict.remoteSide].compactMap { $0 }.first { $0 == kept }?.bytes
      guard let resolved = record.resolvedValue.map({ Data($0.utf8) }) ?? sideBytes, kept.holds(resolved) else { return nil }
      bytes = resolved
    }
    guard try write(bytes, over: conflict, in: repoPath) != nil else { return .keptASave }
    return .wrote(bytes)
  }

  /// What a recorded whole-file resolution did to the working copy.
  private enum AppliedWholeFileResolution {
    /// It wrote the kept side's bytes, or removed the file (nil) when the kept side is a deletion.
    case wrote(Data?)
    /// The file no longer held this device's side (a save since the merge): nothing was written.
    case keptASave
  }

  /// Writes `text` over this device's side of `conflict` (`write(_:over:in:)`).
  private func write(_ text: String, over conflict: ConflictRecord, in repoPath: URL) throws -> String? {
    try write(Data(text.utf8), over: conflict, in: repoPath)
  }

  /// Writes `data` at the conflict's path (nil removes the file), only over this device's side,
  /// and returns its digest (`ConflictResolverResult.written`). Nil when nothing was written: the
  /// file held something else, a save since the merge.
  private func write(_ data: Data?, over conflict: ConflictRecord, in repoPath: URL) throws -> String? {
    let destination = repoPath.appendingPathComponent(conflict.path)
    let wrote = try writesOverLocalSide(of: conflict, in: repoPath) {
      if let data {
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try VaultFileAccess.replace(data, at: destination)
      } else if FileManager.default.fileExists(atPath: destination.path) {
        try FileManager.default.removeItem(at: destination)
      }
    }
    return wrote ? PendingMergeFiles.digest(of: data) : nil
  }

  /// Runs `write` only while the file at the conflict's path still holds this device's side,
  /// what the merge left there, compared just before. A save in the ms before the resolver's
  /// write is the user's: it stays, as a local edit, and the conflict is left for the user.
  /// False when `write` did not run.
  private func writesOverLocalSide(of conflict: ConflictRecord, in repoPath: URL, _ write: () throws -> Void) throws -> Bool {
    try beforeWrite?(conflict.path)
    let url = repoPath.appendingPathComponent(conflict.path)
    let current = FileManager.default.fileExists(atPath: url.path) ? try Data(contentsOf: url) : nil
    let holdsLocalSide = conflict.localSide.map { $0.holds(current) } ?? (current == conflict.localValue.map { Data($0.utf8) })
    guard holdsLocalSide else { return false }
    try write()
    return true
  }

  /// Best-effort device label for the audit trail, parsed from a remote-tracking
  /// branch like `refs/remotes/deviceA/main` → `deviceA`; falls back to `auto`.
  private func auditDeviceId(from branch: String) -> String {
    let parts = branch.split(separator: "/")
    if let i = parts.firstIndex(of: "remotes"), i + 1 < parts.count { return String(parts[i + 1]) }
    return "auto"
  }

  /// A whole-file conflict of an object file or the vault settings: the engine merges it.
  private func canMerge(_ conflict: ConflictRecord) -> Bool {
    guard conflict.field == nil else { return false }
    return conflict.path.hasSuffix(".toml") || conflict.path.hasSuffix(".md") || conflict.path == VaultIdentity.settingsRelativePath
  }
}
