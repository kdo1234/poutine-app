import Foundation

/// The Swift owner for vault text, the twin of src/domain/markdownLineEndings.ts. Decoding (WN2,
/// the Swift side of `decodeVaultText`): UTF-8, without one leading U+FEFF (the byte order mark
/// Windows editors and some sync tools write); the file is not rewritten on read, and the next app
/// save writes it without the mark. Lines (G2): a vault file is read with LF, CRLF or a lone CR
/// line endings and always written with LF. Every Swift parser of a vault file reads and splits
/// its text here (concern `line-split`).
public enum VaultText {
  public static func decode(_ data: Data) -> String? {
    guard let text = String(data: data, encoding: .utf8) else { return nil }
    return withoutByteOrderMark(text)
  }

  public static func read(_ url: URL) -> String? {
    guard let data = SurfacedSyncFailure.optional("sync.vault_text.read_821", absentIfMissing: true, { try Data(contentsOf: url) }) else { return nil }
    return decode(data)
  }

  public static func withoutByteOrderMark(_ text: String) -> String {
    text.unicodeScalars.first == "\u{FEFF}" ? String(String.UnicodeScalarView(text.unicodeScalars.dropFirst())) : text
  }

  /// The lines of `text`, split on "\n", "\r\n" and a lone "\r", without their line endings.
  /// Like `split(separator:omittingEmptySubsequences: false)`: "a\n" is ["a", ""], "" is [""].
  /// The TS line owner markdownTextLines splits the same way (shared/contracts/vault-text/line-cases.json).
  public static func lines(_ text: String) -> [String] {
    var lines: [String] = []
    var line = String.UnicodeScalarView()
    var afterCR = false
    for scalar in text.unicodeScalars {
      if afterCR {
        afterCR = false
        if scalar == "\n" { continue }
      }
      switch scalar {
      case "\n", "\r":
        lines.append(String(line))
        line = String.UnicodeScalarView()
        afterCR = scalar == "\r"
      default:
        line.append(scalar)
      }
    }
    lines.append(String(line))
    return lines
  }
}
