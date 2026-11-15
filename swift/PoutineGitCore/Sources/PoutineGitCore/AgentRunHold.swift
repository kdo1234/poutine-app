import Foundation
import PoutineSyncCore

/// The agent-run sync hold (contract: shared/contracts/agent-run-hold/cases.json;
/// TS writer: electron/agentRunHold.ts). While a sandboxed-agent run on this Mac
/// holds files in the vault, Electron keeps `.git/poutine-agent-run-hold.json`
/// (written under the shared repo write lock). A sync must not commit or merge
/// the working tree then: the run's own commit lands first, so every run stays
/// one commit and no merge checkout overwrites the run's uncommitted files.
/// Runs expire, so a hung or crashed run cannot block sync forever.
public enum AgentRunHold {
  public static let relativePath = AgentRunHoldRule.relativePath

  public static func isActive(repoPath: URL, now: Date = Date()) -> Bool {
    guard let data = SurfacedSyncFailure.optional("git.agent_run_hold.read_23", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(relativePath)) })else { return false }
    return isActive(data: data, now: now)
  }

  public static func isActive(data: Data, now: Date) -> Bool {
    guard let text = String(data: data, encoding: .utf8) else { return false }
    return AgentRunHoldRule.isActive(text, now: now)
  }
}
