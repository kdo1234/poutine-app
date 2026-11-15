import Foundation
import PoutineSyncCore
import PoutineCapture

/// App-internal runtime files that live inside a vault but are never vault content: the
/// runtime diagnostics log (and its tail/last-action files), usage logs and the instance-owner
/// lock. Writing them must not be reported as a vault change —
/// the renderer logged each diagnostics-file change as another diagnostic, an endless
/// write→event→write loop that kept the app from ever going idle.
///
/// The directory prefixes and exact files are MobileRuntimeInternalPaths.generated.swift,
/// emitted from shared/contracts/runtime-internal/paths.json (the TypeScript matcher imports it).
public enum MobileRuntimeInternalPaths {
  /// Whether a vault-relative (or absolute / folder-prefixed) path is an app-internal runtime
  /// file; the part from the last `.poutine/` segment on decides. `\` is a separator, and a
  /// trailing slash stays, the same as `isRuntimeInternalVaultPath`.
  public static func isRuntimeInternal(_ path: String) -> Bool {
    let slashed = path.replacingOccurrences(of: "\\", with: "/")
    let normalized = "/" + String(slashed.drop(while: { $0 == "/" }))
    guard let segment = normalized.range(of: "/.poutine/", options: .backwards) else { return false }
    let fromPoutine = String(normalized[normalized.index(after: segment.lowerBound)...])
    return directories.contains { fromPoutine.hasPrefix($0) } || files.contains(fromPoutine)
  }

  /// Whether a write to `relativePath` is reported to the renderer as a vault change.
  public static func reportsVaultChange(_ relativePath: String) -> Bool {
    !isRuntimeInternal(relativePath)
  }

  /// Appends to an app-internal runtime file (the diagnostics log). These are device-local,
  /// git-excluded and never indexed, so they are not vault writes (STORE-3) and skip the vault
  /// write queue: a log line never waits behind a sync. Any other path is refused.
  public static func append(_ text: String, to relativePath: String, in root: URL, runtimeDebugLogMaxBytes: Int = runtimeDebugLogMaxBytes) throws {
    guard isRuntimeInternal(relativePath) else { throw VaultPathContainmentError.unsafePath(relativePath) }
    let target = try VaultPathContainment.resolve(relativePath, in: root)
    if relativePath == runtimeDebugLogRelativePath {
      try rotateRuntimeDebugLogIfDue(target, previous: VaultPathContainment.resolve(runtimeDebugLogPreviousRelativePath, in: root), maxBytes: runtimeDebugLogMaxBytes)
    }
    try VaultWriteSession.append(Data(text.utf8), to: target)
  }

  /// PV7, shared/contracts/runtime-debug-log/policy.json (the desktop reads it through
  /// src/domain/vaultLogRetention.ts; MobileRuntimeInternalPathsTests checks these against it):
  /// the runtime debug log rotates at 5 MB into `runtime-debug.1.jsonl`, the one older file
  /// kept, checked before each append.
  static let runtimeDebugLogRelativePath = ".poutine/diagnostics/runtime-debug.jsonl"
  static let runtimeDebugLogPreviousRelativePath = ".poutine/diagnostics/runtime-debug.1.jsonl"
  public static let runtimeDebugLogMaxBytes = 5 * 1024 * 1024

  /// The full live file replaces the older file in a single rename, never a remove and then a
  /// move: a crash or failure mid-rotation leaves the older file in place. The desktop does the
  /// same (`renamePath` in electron/vaultLogRetention.ts). `replace` is the test seam.
  static func rotateRuntimeDebugLogIfDue(
    _ live: URL,
    previous: URL,
    maxBytes: Int,
    replace: (String, String) -> Bool = VaultPathContainment.renameReplacing(from:to:)
  ) throws {
    let size = ((SurfacedMobileFailure.optional("mobile.mobile_runtime_internal_paths.attributes_of_item", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: live.path) }))?[.size] as? Int) ?? 0
    guard size >= maxBytes else { return }
    if replace(live.path, previous.path) { return }
    // A concurrent append rotated it first: append to the new live file.
    guard FileManager.default.fileExists(atPath: live.path) else { return }
    throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: previous.path])
  }
}
