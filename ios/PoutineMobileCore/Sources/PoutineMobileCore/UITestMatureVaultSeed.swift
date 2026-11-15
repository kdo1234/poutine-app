import Foundation
import PoutineFileProtection
import PoutineSyncCore

/// `--poutine-ui-test-mature-vault` (BackupReminderUITests): the reminder policy
/// (src/app/gitBackupReminderPolicy.ts) stays quiet for a vault younger than its grace, so a UI test of
/// the reminder launches on a vault that looks old. The first launch of the test finishes onboarding
/// through the UI (a current user, and the commit that creates the person); the seeded launch only moves
/// the vault's `createdAt` back past the grace. The policy itself is untouched.
public enum UITestMatureVaultSeed {
  public static let argument = "--poutine-ui-test-mature-vault"
  /// More than GIT_BACKUP_NEW_VAULT_GRACE_DAYS (7).
  public static let ageDays = 30

  public static func isRequested(arguments: [String]) -> Bool {
    arguments.contains(argument)
  }

  /// settings.yaml text with its `createdAt` line moved to `ageDays` before `now`; nil when the file has no
  /// stamp yet (the vault is not set up, so there is nothing to age).
  public static func backdatedSettings(_ text: String, now: Date = Date()) -> String? {
    var found = false
    let old = UtcTimestamp.string(from: now.addingTimeInterval(-Double(ageDays) * 86_400))
    let lines = VaultText.lines(text).map { line -> String in
      guard line.hasPrefix("createdAt:") else { return line }
      found = true
      return "createdAt: \"\(old)\""
    }
    return found ? lines.joined(separator: "\n") : nil
  }

  /// Ages the vault at `root`; false when it has no stamped settings file.
  @discardableResult
  public static func apply(vaultRoot root: URL) -> Bool {
    let file = root.appendingPathComponent("settings/settings.yaml")
    do {
      let text = try String(contentsOf: file, encoding: .utf8)
      guard let aged = backdatedSettings(text) else { return false }
      try VaultFileAccess.replace(aged, at: file)
      return true
    } catch {
      return false
    }
  }
}
