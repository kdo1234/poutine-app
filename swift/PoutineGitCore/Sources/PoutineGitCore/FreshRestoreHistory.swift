import Foundation
import PoutineSyncCore

/// A Fresh restore makes a new history of the same vault (it keeps the vault id, option A,
/// SY6). Its root commit names the roots of the histories it replaces (the live vault's and the
/// backup's): "Restore vault from backup" plus `Poutine-Fresh-Restore: <root> <root>…`
/// (shared/restore-contract.json; the Mac's restoreFreshExclusive writes the same). Every copy
/// of the old history holds one of those roots, so a peer can tell the restore from a joining
/// device's own unrelated history (`UnrelatedHistoryRule`).
public enum FreshRestoreHistory {
  public static func commitMessage(replacing roots: [String]) -> String {
    "\(RestoreContract.freshCommitSubject)\n\n\(RestoreContract.freshCommitTrailer): \(Set(roots).sorted().joined(separator: " "))\n"
  }

  /// The roots a fresh-restore commit message says it replaced; empty for any other message.
  static func replacedRoots(inMessage message: String) -> Set<String> {
    let prefix = "\(RestoreContract.freshCommitTrailer):"
    guard let line = VaultText.lines(message).last(where: { $0.hasPrefix(prefix) }) else { return [] }
    return Set(line.dropFirst(prefix.count).split(separator: " ").map(String.init))
  }
}

/// Two histories of one vault that share no commit (SY6). A device joining for the first time
/// brings its own history (VaultJoinRule adopts the peer's id), and it merges as before. Refused,
/// and each device asks its user which to keep: a fresh restore's history against a copy of the
/// history it replaced, and any other unrelated history of a peer that has synced
/// this vault before (one side's .git was deleted and made again).
enum UnrelatedHistoryRule {
  /// `local` and `incoming`: each side's roots, each with the roots its fresh-restore trailer
  /// replaced (empty when it is no fresh restore). `peerSyncedBefore`: the peer completed a sync
  /// of this vault before (this vault's sync state). nil: the merge goes on.
  static func cause(local: [String: Set<String>], incoming: [String: Set<String>], peerSyncedBefore: Bool) -> UnrelatedHistoryCause? {
    if local.values.contains(where: { !$0.isDisjoint(with: incoming.keys) }) { return .restoredHere }
    if incoming.values.contains(where: { !$0.isDisjoint(with: local.keys) }) { return .restoredOnPeer }
    return peerSyncedBefore ? .startedOver : nil
  }
}
