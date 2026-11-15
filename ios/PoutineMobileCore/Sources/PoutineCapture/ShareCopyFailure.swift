import Foundation
// The share extension stages through the shared helper (one Swift staging helper, SM3).
@_exported import PoutineShareStagingApple

/// A failed provider file URL or a failed copy is an error, not an empty share.
public enum ShareCopyFailure {
  public static let message = ShareStaging.missingFileMessage

  public static func summary(payloads: [SharedPayload], loading: Bool, copyFailed: Bool) -> String {
    if payloads.isEmpty {
      if copyFailed { return message }
      return loading ? "Loading…" : "Nothing to save"
    }
    let files = payloads.filter {
      switch $0 {
      case .image, .file: return true
      case .url(let url): return url.isFileURL
      case .text: return false
      }
    }.count
    if files > 0 { return files == 1 ? "A file (saved as a source)" : "\(files) files (saved as sources)" }
    let links = Set(payloads.compactMap { payload -> String? in
      if case .url(let url) = payload, !url.isFileURL { return url.absoluteString }
      return nil
    }).count
    if links > 1 { return "A note with \(links) links" }
    if links == 1 { return "A link (saved as a source)" }
    return "A note"
  }

  public static func accept(_ outcome: ShareStageOutcome, into payloads: [SharedPayload], as make: (URL) -> SharedPayload) -> (payloads: [SharedPayload], error: String?) {
    guard let url = outcome.url else { return (payloads, outcome.error) }
    return (payloads + [make(url)], nil)
  }

  /// A thrown copy or provider error in words; running out of space names the storage error.
  @Sendable public static func errorText(_ error: Error) -> String {
    if CaptureOutboxError.isOutOfSpace(error) {
      return CaptureOutboxError.userMessage(for: error)
    }
    let detail = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
    if detail.isEmpty { return message }
    return "\(message) \(detail)"
  }
}
