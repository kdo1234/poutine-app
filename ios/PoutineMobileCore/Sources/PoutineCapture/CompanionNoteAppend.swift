import Foundation
import PoutineSyncCore

/// A re-clip's companion note (decision 22, the same rule as `mergeReclippedNote` in src/domain/browserClipImport.ts): the note
/// is the user's, so a later clip of the page only appends its text under a dated heading, once, and bumps `updatedAt`.
public struct CompanionNoteAppend: Equatable, Sendable {
  /// The page's source id: a note at this id that names another source is not this page's.
  public var sourceId: String
  /// The clip's text.
  public var addition: String
  /// The local day of the clip (`LocalDateKey`).
  public var day: String
  /// The clip's timestamp, written as the note's `updatedAt`.
  public var updatedAt: String

  public init(sourceId: String, addition: String, day: String, updatedAt: String) {
    self.sourceId = sourceId
    self.addition = addition
    self.day = day
    self.updatedAt = updatedAt
  }

  /// `text` (a Markdown note) with the addition appended and `updatedAt` set; nil when the addition is already in it.
  public func applied(to text: String) -> String? {
    guard !text.contains(addition) else { return nil }
    let stamped = settingUpdatedAt(in: text).trimmingCharacters(in: .whitespacesAndNewlines)
    return stamped + "\n\n## Clipped again \(day)\n\n\(addition)\n"
  }

  private func settingUpdatedAt(in text: String) -> String {
    guard text.hasPrefix("+++\n"),
          let close = text.range(of: "\n+++", range: text.index(text.startIndex, offsetBy: 4)..<text.endIndex) else { return text }
    var lines = VaultText.lines(String(text[text.startIndex..<close.lowerBound]))
    if let index = lines.firstIndex(where: { $0.replacingOccurrences(of: " ", with: "").hasPrefix("updatedAt=") }) {
      lines[index] = "updatedAt = \"\(TomlString.escaped(updatedAt))\""
    }
    return lines.joined(separator: "\n") + String(text[close.lowerBound...])
  }
}
