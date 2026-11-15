import Foundation

/// What a field conflict's kept side does to the object file.
public enum ConflictFieldWriteResult: Equatable, Sendable {
  /// The object file with the field set (or removed).
  case written(String)
  /// The file no longer holds the side the conflict recorded (a later sync or edit changed the
  /// field): nothing is written.
  case stale(String)
  /// The engine can't write the field into this file: nothing is written.
  case unwritable(String)
}

/// Applies a kept side of a field conflict (keep local, keep remote, an edited value) to an
/// object file. The one merge engine does it (SYNC-2: PoutineGitCore `MergeEngine`, the
/// TypeScript `writeVaultObjectField` run through JavaScriptCore), so a value keeps its TOML
/// type and a Markdown body or frontmatter field is set like any other (STORE-4); the conflict
/// inbox never edits TOML lines itself. Contract: shared/contracts/merge/field-writes.json.
public protocol ConflictFieldWriting: Sendable {
  /// `text`: the file now (nil: missing). `field`: as the conflict names it (`$body` for a
  /// Markdown body). `expected`: the value the conflict recorded for the side the file holds
  /// (nil: that side lacked the field); `checkExpected` false skips the check. `value`: the
  /// chosen TOML text (a body's text); nil removes the field.
  func writeConflictField(path: String, text: String?, field: String, checkExpected: Bool, expected: String?, value: String?) -> ConflictFieldWriteResult
}
