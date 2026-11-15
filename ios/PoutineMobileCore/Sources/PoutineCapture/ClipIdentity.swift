import CryptoKit
import Foundation

/// The ids a web clip derives, by the same rules as TypeScript (`companionNoteIdForSource` in src/domain/browserClipImport.ts,
/// `sourceIdForClipContent` in src/domain/sources.ts), so a re-clip of a page finds its source and its note instead of making
/// new ones. Vectors for the note id: shared/contracts/source-uri/companion-note-ids.json (TS and Swift tests).
public enum ClipIdentity {
  /// `note_` and the 8 hex digits of the 32-bit FNV-1a hash over the source id's UTF-16 code units.
  public static func companionNoteId(forSourceId sourceId: String) -> String {
    var hash: UInt32 = 0x811c9dc5
    for unit in sourceId.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 0x01000193
    }
    return "note_" + String(format: "%08x", hash)
  }

  /// A clip without a URL is identified by its text (F11): `source_clip_` and the first 12 hex digits of the SHA-256 of the
  /// trimmed text, so the same text clipped again finds the same source. Nil for no text.
  public static func sourceId(forClipText text: String) -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let hex = SHA256.hash(data: Data(trimmed.utf8)).map { String(format: "%02x", $0) }.joined()
    return "source_clip_" + String(hex.prefix(12))
  }
}
