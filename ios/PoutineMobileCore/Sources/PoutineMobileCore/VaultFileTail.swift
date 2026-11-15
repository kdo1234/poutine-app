import Foundation

/// A bounded read of a file (shared/contracts/runtime-debug-log/policy.json, the desktop's
/// fileTailRange / fileTailText in src/domain/vaultLogRetention.ts): a file within `maxBytes`
/// reads whole; a larger one reads its newest `maxBytes` plus the one byte before them and
/// starts after the first line break, so it never begins with a torn line. Only those bytes
/// are read, so Export Debug Log's cost does not depend on how large the log has grown.
public enum VaultFileTail {
  public struct Tail: Equatable, Sendable {
    public let content: String
    public let truncated: Bool
  }

  /// Throws the file system's error for a missing or unreadable file.
  public static func read(_ url: URL, maxBytes: Int) throws -> Tail {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() } // best-effort: closing a finished handle never fails the caller
    let size = Int(try handle.seekToEnd())
    guard size > maxBytes else {
      try handle.seek(toOffset: 0)
      return Tail(content: String(decoding: try handle.readToEnd() ?? Data(), as: UTF8.self), truncated: false)
    }
    try handle.seek(toOffset: UInt64(size - maxBytes - 1))
    let bytes = try handle.readToEnd() ?? Data()
    guard let lineBreak = bytes.firstIndex(of: 0x0a) else { return Tail(content: "", truncated: true) }
    return Tail(content: String(decoding: bytes[bytes.index(after: lineBreak)...], as: UTF8.self), truncated: true)
  }
}
