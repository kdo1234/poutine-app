import Crypto
import Foundation
import PoutineLogging

/// Append-only audit trail of conflict resolutions (B6). Each resolution — manual
/// (inbox) or, later, automatic (field merge) — appends one JSON line to
/// `.poutine/diagnostics/conflict-resolutions.jsonl` so convergence bugs can be
/// reconstructed: which object/field was resolved which way, on which device, when,
/// and the before/after content hashes.
///
/// Device-local (under diagnostics, not synced) and best-effort: a logging failure
/// must never block a resolution. Written by the redacting native log writer (SEC-7,
/// `PoutineNativeLogFile`): the object appears as a path summary (its file name and
/// extension, never its folder path), and `at` carries milliseconds (STORE-10).
public enum ConflictResolutionAudit {
  public static let fileName = "conflict-resolutions.jsonl"

  /// The content's whole SHA-256 in lowercase hex: the log redaction keeps a pure-hex token
  /// (shared/contracts/log-redaction/policy.json), so the full digest reaches the file and can be
  /// compared with any other SHA-256 of the same bytes.
  public static func contentHash(_ data: Data?) -> String? {
    guard let data else { return nil }
    return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  public static func log(
    repoPath: URL,
    objectPath: String,
    field: String?,
    decision: String,
    deviceId: String,
    beforeHash: String?,
    afterHash: String?,
    at date: Date = Date()
  ) {
    // The shared redaction policy keeps each of these: the vault-relative object path as a
    // path token (a path key), the field name and decision, the device's id and content
    // hashes (never the content).
    var fields: [String: PoutineNativeLogValue] = [
      "objectPath": .string(objectPath),
      "decision": .string(decision),
      "deviceId": .string(deviceId),
    ]
    if let field, !field.isEmpty { fields["field"] = .string(field) }
    if let beforeHash { fields["beforeHash"] = .string(beforeHash) }
    if let afterHash { fields["afterHash"] = .string(afterHash) }
    PoutineNativeLogFile.append(
      root: repoPath.resolvingSymlinksInPath(),
      name: fileName,
      event: "sync.conflict.resolution_recorded",
      details: .safe(fields),
      at: date
    )
  }
}
