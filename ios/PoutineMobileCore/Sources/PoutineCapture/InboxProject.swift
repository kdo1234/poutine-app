import Foundation
import PoutineSyncCore

/// The system Inbox project every capture lands in until filed. The ONE native definition
/// (PoutineMobileCore's bootstrap and the capture pipeline both write it from here), kept
/// equal to TS `inboxProjectRecord` (src/domain/inboxProject.ts) by the shared fixture
/// shared/contracts/inbox-project.json.
public enum InboxProject {
  public static let id = "project_inbox"
  public static let name = "Inbox"

  /// The project fields besides format/id/createdAt/updatedAt (schema names: `members`,
  /// never the legacy `participants`).
  public static let fields: [String: QuickCaptureDefaultValue] = [
    CaptureRecordSchemas.Project.Field.name: .string(name),
    CaptureRecordSchemas.Project.Field.description: .string(""),
    CaptureRecordSchemas.Project.Field.favorite: .bool(false),
    CaptureRecordSchemas.Project.Field.members: .array([]),
    CaptureRecordSchemas.Project.Field.pinned: .bool(true),
    CaptureRecordSchemas.Project.Field.archived: .bool(false),
    CaptureRecordSchemas.Project.Field.system: .bool(true),
  ]

  public static let relativePath = "\(VaultObjectDirectories.project)/\(id).toml"

  /// The Inbox project file, stamped `timestamp` (ISO-8601 with milliseconds, as TS writes).
  public static func toml(timestamp: String) -> String {
    CaptureObjectFiles.toml(format: "poutine.project.v1", id: id, timestamp: timestamp, fields: fields)
  }
}
