import Foundation

/// Whether a vault's history is being saved (SD3, STORE-9): the state of its write queue's
/// commits, the iOS side of src/domain/vaultCommitHealth.ts. A failed commit keeps its paths
/// pending and is retried with a bounded backoff (shared/contracts/vault-write-queue/protocol.json
/// `commitRetry`: 2 s doubling to a 60 s cap, 8 times); then the state is `failed` until a new
/// write commits or the user retries. The web layer shows it as the "History isn't being saved"
/// notice (PoutineGit `vaultCommitHealth` event).
public enum VaultCommitHealth: Equatable, Sendable {
  case ok
  case retrying(attempt: Int, nextAt: Date, reason: String)
  case failed(reason: String)

  public static let firstRetryDelay: TimeInterval = 2
  public static let maxRetryDelay: TimeInterval = 60
  public static let maxAttempts = 8

  /// The wait before retry `attempt` (1-based): 2 s, 4 s, 8 s, … capped at 60 s.
  public static func retryDelay(attempt: Int) -> TimeInterval {
    min(firstRetryDelay * pow(2, Double(max(0, attempt - 1))), maxRetryDelay)
  }

  /// The health after the `attempt`-th failure in a row (1-based) at `now`.
  public static func afterFailure(_ attempt: Int, reason: String, now: Date) -> VaultCommitHealth {
    attempt > maxAttempts ? .failed(reason: reason) : .retrying(attempt: attempt, nextAt: now.addingTimeInterval(retryDelay(attempt: attempt)), reason: reason)
  }

  /// A commit failure's reason as one line for the notice (git prints `fatal: …` lines).
  public static func failureReason(_ error: Error) -> String {
    let text = error.localizedDescription
    let line = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
    var reason = line
    for prefix in ["fatal:", "error:"] where reason.lowercased().hasPrefix(prefix) {
      reason = String(reason.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
    }
    while reason.hasSuffix(".") { reason.removeLast() }
    return reason.isEmpty ? "the commit failed" : reason
  }

  /// The web layer's shape (`VaultCommitHealth` in src/domain/vaultCommitHealth.ts).
  public var jsObject: [String: Any] {
    switch self {
    case .ok: return ["state": "ok"]
    case .retrying(let attempt, let nextAt, let reason):
      return ["state": "retrying", "attempt": attempt, "nextAt": (nextAt.timeIntervalSince1970 * 1000).rounded(), "reason": reason]
    case .failed(let reason): return ["state": "failed", "reason": reason]
    }
  }
}
