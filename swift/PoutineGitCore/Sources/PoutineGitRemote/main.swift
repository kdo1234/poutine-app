import Foundation
import PoutineGitCore
import PoutineJSHost
import PoutineSyncCore

/// Windows and Linux entry of `PoutineGitCore` (SYNC-9). One command on stdin, one result line on stdout.
/// Besides remote sync, the conflict inbox's commands (ConflictCommands.swift).
/// Fetch, push, the index, the passive import and history erase stay in the library.
/// Electron holds the repo write lock for this process and answers merge calls on the same pipes.
/// The repo id matches the Mac helper's default (`poutine-mobile-vault`).
@main
struct PoutineGitRemoteMain {
  static func main() async {
    exit(await run())
  }

  private static func run() async -> Int32 {
    let session = ElectronPipeSession()
    let factory: JSBundleRuntimeFactory = { spec in ElectronPipeRuntime(spec: spec, session: session) }
    MergeEngine.installRuntime(factory)
    VaultIdentity.installRuntime(factory)
    GitBackupTar.installRuntime(factory)
    let command: [String: Any]
    do {
      command = try session.readCommand()
    } catch {
      session.writeResult(["op": "done", "status": "error", "errorCode": "sync_failed", "message": "Remote Sync did not receive a command."])
      return 1
    }
    let result = await perform(command)
    session.writeResult(result)
    return 0
  }

  private static func perform(_ command: [String: Any]) async -> [String: Any] {
    let name = command["command"] as? String ?? ""
    let repoPath = (command["repoPath"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let remoteUrl = (command["remoteUrl"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let deviceId = (command["deviceId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if repoPath.isEmpty { return done(status: "error", errorCode: "not_configured", message: "No vault is open.") }
    if ConflictCommands.names.contains(name) {
      if deviceId.isEmpty { return done(status: "error", errorCode: "sync_failed", message: "This device has no id yet, so the conflict was left as it is.") }
      do {
        let payload = try await ConflictCommands.run(name, command: command, repoPath: URL(fileURLWithPath: repoPath), deviceId: deviceId)
        var fields = done(status: "complete", errorCode: nil, message: "")
        fields["payload"] = payload
        return fields
      } catch {
        return done(status: "error", errorCode: "conflict_failed", message: describe(error))
      }
    }
    if remoteUrl.isEmpty { return done(status: "error", errorCode: "not_configured", message: "No remote is configured.") }
    if deviceId.isEmpty { return done(status: "error", errorCode: "sync_failed", message: "This device has no id yet, so Remote Sync stopped.") }
    if let token = command["remoteToken"] as? String, token.contains(where: { $0 == "\n" || $0 == "\r" }) {
      return done(status: "error", errorCode: "sync_failed", message: "The remote token contains a line break, so it was not sent.")
    }
    // Open shared vault: `repoPath` is the folder to make, so no vault or service exists yet.
    if name == "remote_clone" {
      do {
        let cloned = try await RemoteSharedVaultClone.clone(into: URL(fileURLWithPath: repoPath), remoteUrl: remoteUrl, credentials: credentials(from: command))
        var fields = done(status: "complete", errorCode: "cloned", message: "Opened the shared vault.")
        fields["vaultId"] = cloned.vaultId
        return fields
      } catch {
        return done(status: "error", errorCode: "clone_failed", message: describe(error))
      }
    }
    let service = RemoteRelaySyncService(
      repoPath: URL(fileURLWithPath: repoPath),
      repoId: "poutine-mobile-vault",
      deviceId: deviceId,
      deviceName: command["deviceName"] as? String ?? "",
      writeLock: NoopRepoWriteLock()
    )
    let credentials = credentials(from: command)
    switch name {
    case "remote_sync_verify":
      do {
        let status = try await service.verifyRemote(remoteUrl: remoteUrl, credentials: credentials)
        switch status {
        case .empty:
          return done(status: "complete", errorCode: "empty", message: "The remote is empty and will be initialized by the first sync.")
        case .matched:
          return done(status: "complete", errorCode: "matched", message: "The remote already syncs this vault.")
        }
      } catch {
        return done(status: "error", errorCode: verifyCode(error), message: describe(error))
      }
    case "remote_sync_now", "remote_sync_push":
      let summary = await service.sync(remoteUrl: remoteUrl, credentials: credentials, pushOnly: name == "remote_sync_push")
      return summaryFields(summary)
    case "erase_remote_note_history":
      let objectPath = command["objectPath"] as? String ?? ""
      if objectPath.isEmpty { return done(status: "error", errorCode: "sync_failed", message: "Name the note to erase.") }
      let summary = await service.eraseRemoteNoteHistory(
        remoteUrl: remoteUrl,
        credentials: credentials,
        objectPath: objectPath,
        previewOnly: (command["previewOnly"] as? NSNumber)?.boolValue ?? false
      )
      var fields = done(status: summary.status.rawValue, errorCode: summary.status == .error ? "sync_failed" : nil, message: summary.message)
      if let rewritten = summary.rewrittenCommits { fields["rewrittenCommits"] = rewritten }
      return fields
    default:
      return done(status: "error", errorCode: "sync_failed", message: "Remote Sync does not know that command.")
    }
  }

  private static func credentials(from command: [String: Any]) -> RemoteGitCredentials? {
    guard let token = command["remoteToken"] as? String else { return nil }
    let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    return RemoteGitCredentials(username: command["remoteUsername"] as? String ?? "", token: trimmed)
  }

  private static func summaryFields(_ summary: RemoteRelaySyncSummary) -> [String: Any] {
    var fields = done(
      status: summary.status.rawValue,
      errorCode: summary.status == .error ? "sync_failed" : nil,
      message: summary.message
    )
    if summary.readOnly { fields["readOnly"] = true }
    return fields
  }

  private static func verifyCode(_ error: Error) -> String {
    switch error as? RemoteGitRelayError {
    case .wrongVault: "wrong_vault"
    case .notAPoutineRelay: "not_poutine_relay"
    case .vaultNotStamped: "vault_not_stamped"
    case .authenticationFailed: "auth_failed"
    case .remoteNotPrivate: "remote_not_private"
    default: "error"
    }
  }

  private static func describe(_ error: Error) -> String {
    (error as? LocalizedError)?.errorDescription ?? String(describing: error)
  }

  private static func done(status: String, errorCode: String?, message: String) -> [String: Any] {
    var fields: [String: Any] = ["op": "done", "status": status, "message": message]
    if let errorCode { fields["errorCode"] = errorCode }
    return fields
  }
}
