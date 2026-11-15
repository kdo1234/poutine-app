import Testing
@testable import PoutineGitCore

/// The bundle base is the closest ancestor the peer already has. Two ancestors the same
/// distance from HEAD used to be picked from a Set, so the preferred peer did not win the
/// tie and two devices could bundle different commits (SYNC-1).
@Suite struct BaseCommitSelectionSuite {
  @Test func preferredRemoteWinsADistanceTieAndOtherHeadsStayInCommitOrder() {
    let heads = [
      "refs/remotes/c/main": "ccc",
      "refs/remotes/b/main": "bbb",
      "refs/remotes/a/main": "",
    ]
    let ordered = orderedBaseCandidates(heads: heads, preferredRemoteRef: "refs/remotes/b/main")
    #expect(ordered == ["bbb", "ccc"])
    #expect(selectClosestBase(ordered) { _ in 1 } == "bbb")
    #expect(selectClosestBase(ordered) { $0 == "ccc" ? 0 : 4 } == "ccc")
    #expect(selectClosestBase(ordered) { $0 == "bbb" ? nil : 2 } == "ccc")
  }
}
