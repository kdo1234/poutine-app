import Foundation
import Synchronization
import UniformTypeIdentifiers

/// What copying one shared file came to: the staged copy, or the reason there is none.
public struct ShareStageOutcome: Sendable {
  public var url: URL?
  public var error: String?
  public init(url: URL?, error: String?) {
    self.url = url
    self.error = error
  }
}

/// A Share extension's copies of what was shared, on iOS and on the Mac (SM3: one staging
/// helper). An item provider's file URL is valid only inside its callback, so the file is copied
/// out first, with `loadFileRepresentation` (never its bytes in memory: an extension's memory
/// budget is small). Every copy of one share lives in one folder: on iOS it is removed once the
/// share is saved to the outbox (which copied the files) or cancelled, and a folder an extension
/// killed before that left behind is removed by the next share; on the Mac it sits next to the
/// share's manifest until the app has saved the share.
public final class ShareStaging: Sendable {
  public static let folderPrefix = "PoutineShare-"
  /// A provider that hands over no file and no error.
  public static let missingFileMessage = "The file could not be copied."
  public let directory: URL
  private let filesLock = Mutex(())
  // isolation: FileManager is not Sendable; every use of this copier holds `filesLock`.
  nonisolated(unsafe) private let files: FileManager

  public init(
    parent: URL = FileManager.default.temporaryDirectory,
    folderName: String = "\(ShareStaging.folderPrefix)\(UUID().uuidString)",
    fileManager: FileManager = .default
  ) {
    files = fileManager
    directory = parent.appendingPathComponent(folderName, isDirectory: true)
  }

  /// A copy of `url` in this share's folder, named `suggestedName` (with the file's extension)
  /// when the provider suggests one. The name is the last path component only, run through
  /// `SourceFileName.sanitized`, the rule the vault source names use.
  public func stage(copying url: URL, suggestedName: String?) throws -> URL {
    let base = SourceFileName.sanitized(suggestedName ?? url.lastPathComponent)
    let name = stagedName(base: base, suggestedName: suggestedName, pathExtension: url.pathExtension)
    let copy = directory.appendingPathComponent(UUID().uuidString, isDirectory: true).appendingPathComponent(name)
    try filesLock.withLock { _ in
      try files.createDirectory(at: copy.deletingLastPathComponent(), withIntermediateDirectories: true)
      try files.copyItem(at: url, to: copy)
    }
    return copy
  }

  /// Copies `provider`'s file of `type` into this share's folder. A provider error, a missing
  /// file URL or a thrown copy becomes the outcome's `error` (`errorText` words a thrown error),
  /// never an empty share.
  public func stageFile(_ provider: NSItemProvider, type: UTType, errorText: @escaping @Sendable (Error) -> String) async -> ShareStageOutcome {
    let suggestedName = provider.suggestedName
    return await withCheckedContinuation { continuation in
      _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, providerError in
        let outcome = Self.stage(providerURL: url, providerError: providerError, errorText: errorText) { source in
          try self.stage(copying: source, suggestedName: suggestedName)
        }
        continuation.resume(returning: outcome)
      }
    }
  }

  /// The outcome of one provider callback: its error, no file, or the copy `copying` made.
  public static func stage(providerURL: URL?, providerError: Error?, errorText: (Error) -> String, copying copy: (URL) throws -> URL) -> ShareStageOutcome {
    if let providerError {
      return ShareStageOutcome(url: nil, error: errorText(providerError))
    }
    guard let providerURL else {
      return ShareStageOutcome(url: nil, error: missingFileMessage)
    }
    do {
      return ShareStageOutcome(url: try copy(providerURL), error: nil)
    } catch {
      return ShareStageOutcome(url: nil, error: errorText(error))
    }
  }

  private func stagedName(base: String, suggestedName: String?, pathExtension: String) -> String {
    guard suggestedName != nil, !pathExtension.isEmpty, pathExtension != ".", pathExtension != "..", !pathExtension.contains("/") else {
      return base
    }
    return "\(base).\(pathExtension)"
  }

  /// The share was saved or cancelled: its copies go.
  public func discard() {
    filesLock.withLock { _ in
      try? files.removeItem(at: directory) // best-effort: a staging file the next sweep removes
    }
  }

  /// Folders of earlier shares (an extension killed before it discarded them), older than `age`.
  public static func removeLeftovers(in parent: URL = FileManager.default.temporaryDirectory, olderThan age: TimeInterval = 3_600, now: Date = Date(), fileManager: FileManager = .default) {
    let entries = (try? fileManager.contentsOfDirectory(at: parent, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] // best-effort: a staging folder that cannot be listed has nothing to sweep
    for entry in entries where entry.lastPathComponent.hasPrefix(folderPrefix) {
      let modified = (try? entry.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast // best-effort: a staging file with no modification date is treated as old
      if now.timeIntervalSince(modified) > age { try? fileManager.removeItem(at: entry) } // best-effort: a staging file the next sweep removes
    }
  }
}
