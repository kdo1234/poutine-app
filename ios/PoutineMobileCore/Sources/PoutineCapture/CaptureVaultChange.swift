import Foundation
import PoutineSyncCore

/// How one file of a capture is checked against the file on disk, inside the write job that
/// writes it (READ-3: the file decides, never the outbox's memory of it).
public enum CaptureWriteRule: Equatable, Sendable {
  /// A new capture object: written only when the file is absent. A file already there that is
  /// this capture's own earlier write — the same bytes, or (an object file the user edited since)
  /// the capture's `id` and `createdAt` marker — counts as written and is left alone, so a retry
  /// never overwrites. Any other file there is a clash.
  case create(marker: CaptureFileMarker?)
  /// Written only when the file is missing, never compared: an object several captures share
  /// (the Inbox project, a web source a re-clip lands on, whose edits are kept).
  case createIfMissing
  /// Replaces the file only while it still holds `expected` (what this capture wrote): "Make
  /// note" never rewrites a file edited since the capture.
  case replace(expected: Data)
  /// A re-clipped page's companion note: written whole when absent; when it exists and names this source, the clip's text is
  /// appended once (`CompanionNoteAppend`); a note of another source there is a clash.
  case appendClip(CompanionNoteAppend)
}

/// What identifies a capture's own object file whatever the user changed in it since: its id
/// and creation time (both derived from the capture, never edited by the app).
public struct CaptureFileMarker: Equatable, Sendable {
  public var id: String
  public var createdAt: String

  public init(id: String, createdAt: String) {
    self.id = id
    self.createdAt = createdAt
  }

  /// The file holds `id = "<id>"` and `createdAt = "<createdAt>"` lines (TOML or Markdown front matter).
  public func matches(_ data: Data) -> Bool {
    guard let text = String(data: data, encoding: .utf8) else { return false }
    let fields = TomlFields.read(captureTomlPart(of: text))
    guard fields["id"]?.text == id else { return false }
    // The instant, not the spelling: TypeScript rewrites `createdAt` bare and with milliseconds.
    if let wanted = TomlFields.instant(.string(createdAt)), let found = TomlFields.instant(fields["createdAt"]) { return wanted == found }
    return fields["createdAt"]?.text == createdAt
  }

}

/// The TOML of a file: the whole text, or the front matter between the `+++` lines of a Markdown object.
func captureTomlPart(of text: String) -> String {
  guard text.hasPrefix("+++\n") else { return text }
  let rest = text.dropFirst(4)
  guard let close = rest.range(of: "\n+++") else { return String(rest) }
  return String(rest[..<close.lowerBound]) + "\n"
}

public struct CaptureFileWrite: Equatable, Sendable {
  public var relativePath: String
  public var content: CaptureVaultFile.Content
  public var rule: CaptureWriteRule

  public init(relativePath: String, content: CaptureVaultFile.Content, rule: CaptureWriteRule) {
    self.relativePath = relativePath
    self.content = content
    self.rule = rule
  }

  /// The bytes to write (an attachment is read from the outbox).
  public func data() throws -> Data {
    switch content {
    case .text(let text): Data(text.utf8)
    case .copy(let url): try Data(contentsOf: url)
    }
  }
}

public struct CaptureFileRemoval: Equatable, Sendable {
  public var relativePath: String
  /// Removed only while the file still holds these bytes (what the capture wrote).
  public var expected: Data

  public init(relativePath: String, expected: Data) {
    self.relativePath = relativePath
    self.expected = expected
  }
}

/// Everything one capture changes in its vault: ONE job of the vault's write queue (STORE-9),
/// so a capture's files never span two commits, and every rule is checked before anything is
/// written (all or nothing).
public struct CaptureVaultChange: Equatable, Sendable {
  public var captureId: String
  public var writes: [CaptureFileWrite]
  public var removals: [CaptureFileRemoval]

  public init(captureId: String, writes: [CaptureFileWrite], removals: [CaptureFileRemoval] = []) {
    self.captureId = captureId
    self.writes = writes
    self.removals = removals
  }
}

public enum CaptureVaultRefusal: Equatable, Sendable {
  /// A create found another object's file at the capture's path (`conflictRecorded`: the
  /// capture's version was put in the conflict inbox, STORE-4).
  case clash(path: String, conflictRecorded: Bool)
  /// A replace or removal found the file edited (or gone) since the capture wrote it.
  case editedSinceCapture(path: String)
}

public enum CaptureVaultChangeOutcome: Equatable, Sendable {
  /// `written`: files this job wrote; `kept`: files already holding this capture's earlier
  /// write (left alone); `removed`: files it removed.
  case applied(written: [String], kept: [String], removed: [String])
  case refused(CaptureVaultRefusal)

  public var touchedPaths: [String] {
    guard case .applied(let written, let kept, _) = self else { return [] }
    return written + kept
  }
}

public enum CaptureVaultChangeError: Error, Equatable, LocalizedError {
  case refused(CaptureVaultRefusal)

  public var errorDescription: String? {
    switch self {
    case .refused(.clash(let path, let recorded)):
      "Another object already uses \(path), so the capture was not saved over it." + (recorded ? " The capture's version is in the conflict inbox." : "")
    case .refused(.editedSinceCapture(let path)):
      "\(path) was changed since it was captured, so it was left as it is. Edit it in Poutine instead."
    }
  }
}

/// The one decision both capture writers apply inside their job: given the files as they are
/// (`read`: nil when absent), the files to write and remove, or why nothing may be written.
public enum CaptureVaultChangeDecision {
  public struct Plan: Equatable, Sendable {
    public var writes: [(path: String, data: Data)]
    public var kept: [String]
    public var removals: [String]

    public static func == (lhs: Plan, rhs: Plan) -> Bool {
      lhs.writes.map(\.path) == rhs.writes.map(\.path) && lhs.writes.map(\.data) == rhs.writes.map(\.data)
        && lhs.kept == rhs.kept && lhs.removals == rhs.removals
    }
  }

  public enum Result: Equatable, Sendable {
    case write(Plan)
    case refuse(CaptureVaultRefusal, clashing: (path: String, data: Data)?)

    public static func == (lhs: Result, rhs: Result) -> Bool {
      switch (lhs, rhs) {
      case (.write(let a), .write(let b)): a == b
      case (.refuse(let a, let x), .refuse(let b, let y)): a == b && x?.path == y?.path && x?.data == y?.data
      default: false
      }
    }
  }

  public static func decide(_ change: CaptureVaultChange, read: (String) throws -> Data?) throws -> Result {
    var plan = Plan(writes: [], kept: [], removals: [])
    for write in change.writes {
      let current = try read(write.relativePath)
      switch write.rule {
      case .createIfMissing:
        if current == nil { plan.writes.append((write.relativePath, try write.data())) }
      case .create(let marker):
        let data = try write.data()
        guard let current else {
          plan.writes.append((write.relativePath, data))
          continue
        }
        if current == data || marker?.matches(current) == true {
          plan.kept.append(write.relativePath)
        } else {
          return .refuse(.clash(path: write.relativePath, conflictRecorded: false), clashing: (write.relativePath, data))
        }
      case .replace(let expected):
        let data = try write.data()
        if current == data {
          plan.kept.append(write.relativePath)
        } else if current == expected {
          plan.writes.append((write.relativePath, data))
        } else {
          return .refuse(.editedSinceCapture(path: write.relativePath), clashing: nil)
        }
      case .appendClip(let clip):
        let data = try write.data()
        guard let current else {
          plan.writes.append((write.relativePath, data))
          continue
        }
        guard let text = String(data: current, encoding: .utf8),
              TomlFields.read(captureTomlPart(of: text))["sourceId"]?.text == clip.sourceId else {
          return .refuse(.clash(path: write.relativePath, conflictRecorded: false), clashing: (write.relativePath, data))
        }
        if let appended = clip.applied(to: text) {
          plan.writes.append((write.relativePath, Data(appended.utf8)))
        } else {
          plan.kept.append(write.relativePath)
        }
      }
    }
    for removal in change.removals {
      guard let current = try read(removal.relativePath) else { continue }
      guard current == removal.expected else { return .refuse(.editedSinceCapture(path: removal.relativePath), clashing: nil) }
      plan.removals.append(removal.relativePath)
    }
    return .write(plan)
  }
}
