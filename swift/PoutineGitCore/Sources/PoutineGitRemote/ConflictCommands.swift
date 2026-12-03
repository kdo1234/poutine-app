import Foundation
import PoutineGitCore
import PoutineSyncCore

/// The conflict inbox where no LAN sync helper runs (Linux, Windows; PORT-1): the commands the Mac
/// helper answers (`HelperProtocol`), on the same `ConflictResolutionService` and repository the
/// remote sync round uses. Electron holds the repo write lock for this process, as the Mac engine
/// holds it around a resolution, and answers merge calls on the pipes.
enum ConflictCommands {
  static let names: Set<String> = [
    "list_conflicts", "resolve_conflict", "resolve_conflict_group", "promote_conflict_copy",
    "discard_conflict_copy", "resolve_held_deletion", "resolve_unrelated_history",
  ]

  struct Invalid: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
  }

  private struct Listing: Encodable {
    let conflicts: [EnrichedConflictEntry]
    let heldDeletions: [HeldDeletion]
    let unrelatedHistories: [UnrelatedHistoryQuestion]
  }

  private struct Event: Encodable {
    let kind: String
    let id: String
    let decision: String
    let objectPath: String?
  }

  private struct Resolved: Encodable { let events: [Event] }
  private struct Removed: Encodable { let removed: [String] }

  /// The command's answer as a JSON object (dates as the Mac helper writes them).
  static func run(_ name: String, command: [String: Any], repoPath: URL, deviceId: String) async throws -> Any {
    let repository = LibGit2VaultRepository(
      repoPath: repoPath,
      repoId: "poutine-mobile-vault",
      deviceId: deviceId,
      deviceName: command["deviceName"] as? String ?? "",
      driver: BundledLibGit2RepositoryDriver(),
      conflictResolver: StructuredPoutineGitConflictResolver()
    )
    let service = ConflictResolutionService(repoPath: repoPath, repository: repository)
    switch name {
    case "list_conflicts":
      return try await json(Listing(
        conflicts: service.listConflicts(),
        heldDeletions: service.listHeldDeletions(),
        unrelatedHistories: service.listUnrelatedHistories()
      ))
    case "resolve_conflict":
      let outcome = try await service.resolve(id: conflictId(command), decision: conflictDecision(command["decision"]), deviceId: deviceId)
      return try json(resolved(outcome.events))
    case "resolve_conflict_group":
      let inputs = command["resolutions"] as? [[String: Any]] ?? []
      guard !inputs.isEmpty else { throw Invalid("Name the conflicts to resolve.") }
      let resolutions = try inputs.map { input in
        guard let id = input["id"] as? String, !id.isEmpty else { throw Invalid("A resolution names no conflict.") }
        return try ConflictResolutionService.Resolution(id: id, decision: conflictDecision(input["decision"]), value: input["value"] as? String)
      }
      let outcome = try await service.resolveGroup(resolutions, deviceId: deviceId)
      return try json(resolved(outcome.events))
    case "promote_conflict_copy":
      let outcome = try await service.promote(id: conflictId(command), deviceId: deviceId)
      return try json(resolved(outcome.events))
    case "discard_conflict_copy":
      let outcome = try await service.discard(id: conflictId(command))
      return try json(resolved(outcome.events))
    case "resolve_held_deletion":
      guard let decision = (command["decision"] as? String).flatMap(HeldDeletionDecision.init(rawValue:)) else { throw Invalid("That is not a held-deletion answer.") }
      return try await json(Removed(removed: service.resolveHeldDeletion(id: conflictId(command), decision: decision, deviceId: deviceId)))
    case "resolve_unrelated_history":
      guard let decision = (command["decision"] as? String).flatMap(UnrelatedHistoryDecision.init(rawValue:)) else { throw Invalid("That is not an answer to this question.") }
      let id = try conflictId(command)
      try await service.resolveUnrelatedHistory(id: id, decision: decision, deviceId: deviceId)
      return try json(Resolved(events: [Event(kind: "resolved", id: id, decision: decision.rawValue, objectPath: nil)]))
    default:
      throw Invalid("The conflict inbox does not know that command.")
    }
  }

  private static func conflictId(_ command: [String: Any]) throws -> String {
    guard let id = command["conflictId"] as? String, !id.isEmpty else { throw Invalid("Name the conflict.") }
    return id
  }

  private static func conflictDecision(_ value: Any?) throws -> ConflictResolutionDecision {
    guard let decision = (value as? String).flatMap(ConflictResolutionDecision.init(rawValue:)) else { throw Invalid("That is not a conflict decision.") }
    return decision
  }

  private static func resolved(_ events: [ConflictResolutionEvent]) -> Resolved {
    Resolved(events: events.map { Event(kind: $0.kind.rawValue, id: $0.id, decision: $0.decision, objectPath: $0.objectPath) })
  }

  private static func json(_ value: some Encodable) throws -> Any {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    return try JSONSerialization.jsonObject(with: encoder.encode(value))
  }
}
