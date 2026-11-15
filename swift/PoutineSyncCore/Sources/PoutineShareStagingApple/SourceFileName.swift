import Foundation

public enum SourceFileName {
  /// The one Swift source file-name rule. Mirrors `sanitizeSourceFileName` (src/domain/sourceFiles.ts) — `|| 'file'`
  /// included — held to the same cases by shared/contracts/source-file-names.json: keep
  /// (after composing to NFC) the last path segment's Unicode letters (L*) and numbers (N*) and `._- ()`, collapse
  /// every other run to `_`, trim spaces; empty, `.` and `..` become `file`.
  public static func sanitized(_ name: String) -> String {
    let base = name.precomposedStringWithCanonicalMapping.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
    var result = ""
    var replacing = false
    for scalar in base.unicodeScalars {
      if isKeptScalar(scalar) {
        result.unicodeScalars.append(scalar)
        replacing = false
      } else if !replacing {
        result += "_"
        replacing = true
      }
    }
    let trimmed = result.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty || trimmed == "." || trimmed == ".." ? "file" : capped(trimmed)
  }

  /// The longest source file name in UTF-8 bytes (WN1; TS `sourceFileNameMaxBytes`).
  public static let maxBytes = 200
  /// An extension longer than this is part of the name, not an extension, when a name is cut.
  private static let extensionMaxBytes = 16

  /// `name` cut to `maxBytes`, keeping a short extension and cutting on a code-point boundary.
  private static func capped(_ name: String) -> String {
    guard name.utf8.count > maxBytes else { return name }
    var stemPart = name
    var extensionPart = ""
    if let dot = name.lastIndex(of: "."), dot > name.startIndex, name[dot...].utf8.count <= extensionMaxBytes {
      stemPart = String(name[..<dot])
      extensionPart = String(name[dot...])
    }
    var budget = maxBytes - extensionPart.utf8.count
    var stem = String.UnicodeScalarView()
    for scalar in stemPart.unicodeScalars {
      budget -= String(scalar).utf8.count
      if budget < 0 { break }
      stem.append(scalar)
    }
    return String(stem) + extensionPart
  }

  /// `\p{L}`, `\p{N}` or one of `._- ()` (JS regex classes; CharacterSet.letters would also
  /// keep combining marks, which JS replaces).
  private static func isKeptScalar(_ scalar: Unicode.Scalar) -> Bool {
    if "._- ()".unicodeScalars.contains(scalar) { return true }
    switch scalar.properties.generalCategory {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
         .decimalNumber, .letterNumber, .otherNumber:
      return true
    default:
      return false
    }
  }
}
