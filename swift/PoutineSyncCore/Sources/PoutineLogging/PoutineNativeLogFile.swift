import Foundation
import PoutineFileProtection

/// The one native writer of a log persisted to disk (SEC-7): a JSON line per entry in a vault's
/// device-local `.poutine/diagnostics/<name>` (never synced or committed), every field passed
/// through the native logger's shared redaction (`PoutineNativeLogFormatter.sanitizedFields`:
/// content, secret, path and URL keys redacted; emails, URLs, absolute paths and long tokens in
/// values masked), with `at` as an ISO 8601 UTC time with milliseconds (STORE-10). Best-effort: a
/// failed write never fails its caller.
public enum PoutineNativeLogFile {
  /// The device-local diagnostics folder of the vault at `root`.
  public static func diagnosticsFolder(root: URL) -> URL {
    root.appendingPathComponent(".poutine", isDirectory: true).appendingPathComponent("diagnostics", isDirectory: true)
  }

  /// `at`'s ISO 8601 UTC text with milliseconds (`2026-10-17T09:41:07.123Z`), as JavaScript's `toISOString`.
  public static func timestamp(_ at: Date) -> String {
    UtcTimestamp.string(from: at)
  }

  /// The JSON line `append` writes (tests read it back).
  public static func line(event: String, details: PoutineNativeLogDetails, at: Date = Date()) -> Data? {
    var entry: [String: Any] = ["at": timestamp(at), "event": PoutineNativeLogFormatter.isValidEvent(event) ? event : "native.invalid_event"]
    for (key, value) in PoutineNativeLogFormatter.sanitizedFields(details) {
      switch value {
      case .string(let text): entry[key] = text
      case .int(let number): entry[key] = number
      case .double(let number): entry[key] = number
      case .bool(let flag): entry[key] = flag
      case .stringArray(let values): entry[key] = values
      }
    }
    guard var data = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]) else { return nil } // best-effort: a diagnostics write never fails its caller
    data.append(0x0A)
    return data
  }

  /// Appends one redacted entry to `.poutine/diagnostics/<name>` of the vault at `root`.
  public static func append(root: URL, name: String, event: String, details: PoutineNativeLogDetails, at: Date = Date()) {
    guard let data = line(event: event, details: details, at: at), !name.contains("/") else { return }
    let folder = diagnosticsFolder(root: root)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) // best-effort: a diagnostics write never fails its caller
    let url = folder.appendingPathComponent(name)
    if let handle = try? FileHandle(forWritingTo: url) { // best-effort: a diagnostics write never fails its caller
      defer { try? handle.close() } // best-effort: a diagnostics write never fails its caller
      _ = try? handle.seekToEnd() // best-effort: a diagnostics write never fails its caller
      try? handle.write(contentsOf: data) // best-effort: a diagnostics write never fails its caller
    } else {
      try? VaultFileAccess.replace(data, at: url) // best-effort: a diagnostics write never fails its caller
    }
  }

  /// Free-form diagnostic values as log fields (nested dictionaries flattened as `parent.child`).
  public static func fields(_ values: [String: Any], prefix: String = "") -> [String: PoutineNativeLogValue] {
    var out: [String: PoutineNativeLogValue] = [:]
    for (key, value) in values {
      let name = prefix.isEmpty ? key : "\(prefix).\(key)"
      switch value {
      case let text as String: out[name] = .string(text)
      case let flag as Bool: out[name] = .bool(flag)
      case let number as Int: out[name] = .int(number)
      case let number as Double: out[name] = .double(number)
      case let texts as [String]: out[name] = .stringArray(texts)
      case let nested as [String: Any]: out.merge(fields(nested, prefix: name)) { _, new in new }
      default: out[name] = .string(String(describing: value))
      }
    }
    return out
  }
}
