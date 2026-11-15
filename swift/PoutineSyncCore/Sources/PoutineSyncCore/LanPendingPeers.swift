import Foundation

/// Which paired peers still lack this device's latest commit (L2). A host that drives
/// background sync (the Mac helper) reports the set so Electron can hold off idle
/// sleep for a bounded time and wake an iPhone with a silent push while it is
/// non-empty.
///
/// A peer is acknowledged when a sync with it completed at (or after) the current
/// head, or when what we know of its branch (our remote-tracking ref for it) already
/// contains the head. Anything else — including a peer never synced this session — is
/// pending.
public enum LanPendingPeers {
  public static func compute(
    head: String,
    peers: [String],
    syncedHead: [String: String],
    trackingHead: [String: String],
    isAncestor: (String, String) async -> Bool
  ) async -> Set<String> {
    var pending = Set<String>()
    for peer in peers {
      if syncedHead[peer] == head { continue }
      if let tracking = trackingHead[peer] {
        if tracking == head { continue }
        if await isAncestor(head, tracking) { continue }
      }
      pending.insert(peer)
    }
    return pending
  }
}
