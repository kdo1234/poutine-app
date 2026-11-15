import Foundation
import Testing
@testable import PoutineCapture

// L4: the capture payload for a poutine:// link is the web parser's corpus
// (shared/contracts/links/cases.json, TS: src/domain/poutineNavigationLinks.test.ts).
// The id segment stays in the path: poutine://object/task_123 is /object/task_123,
// not /object.

private let linkCasesURL = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .appendingPathComponent("shared/contracts/links/cases.json")

private struct LinkFile: Decodable {
  struct IOS: Decodable {
    var path: String
    var query: String
    var vaultId: String?
    var absolute: String
  }

  struct Case: Decodable {
    var name: String
    var url: String
    var ios: IOS?
  }

  var cases: [Case]
}

@Suite struct PoutineDeepLinkTests {
  @Test func navigationLinksMatchTheSharedCorpus() throws {
    let cases = try JSONDecoder().decode(LinkFile.self, from: Data(contentsOf: linkCasesURL)).cases
    #expect(cases.count >= 20)
    for vector in cases {
      if let ios = vector.ios {
        let url = try #require(URL(string: vector.url), "\(vector.name) parses")
        let payload = PoutineDeepLink.webLayerPayload(for: url)
        #expect(payload.path == ios.path, "\(vector.name) path")
        #expect(payload.query == ios.query, "\(vector.name) query")
        #expect(payload.url == ios.absolute, "\(vector.name) url")
        #expect(PoutineDeepLink.linkVaultId(for: url) == ios.vaultId, "\(vector.name) vault")
      } else {
        #expect(URL(string: vector.url) == nil, "\(vector.name) is not a URL")
      }
    }
  }

  @Test func theInboxKnowsEachWebViewsOpenVaultUntilItGoes() {
    let inbox = WebLayerDeepLinkInbox()
    inbox.setOpenVault("vault_a", for: "view1")
    #expect(inbox.openVault(for: "view1") == "vault_a")
    inbox.setOpenVault("", for: "view1")
    #expect(inbox.openVault(for: "view1") == nil)
    inbox.setOpenVault("vault_b", for: "view1")
    inbox.drop("view1")
    #expect(inbox.openVault(for: "view1") == nil)
  }

  /// Y14: links that arrive before any window wait in a bounded queue that keeps the newest.
  @Test func pendingLinksKeepOnlyTheNewestUpToTheBound() {
    var pending: [String] = []
    let links = (0..<(PoutineDeepLink.maxPendingLinks + 3)).map { "poutine://object/task_\($0)" }
    for link in links { PoutineDeepLink.queuePending(link, in: &pending) }
    #expect(pending == Array(links.suffix(PoutineDeepLink.maxPendingLinks)))
    let inbox = WebLayerDeepLinkInbox()
    for link in links { inbox.queue(PoutineDeepLink.WebLayerPayload(path: "/object", query: "", url: link), for: "window-a") }
    #expect(inbox.take(for: "window-a").map(\.url) == Array(links.suffix(PoutineDeepLink.maxPendingLinks)))
  }

  /// Finding: a cold-launch link was pushed into the web view before its page listened, and
  /// lost. It now waits in the window's queue until the page takes it, once, in order.
  @Test func aLinkWaitsForItsWindowsPageAndIsTakenOnceInOrder() throws {
    let inbox = WebLayerDeepLinkInbox()
    let first = PoutineDeepLink.webLayerPayload(for: try #require(URL(string: "poutine://tasks")))
    let second = PoutineDeepLink.webLayerPayload(for: try #require(URL(string: "poutine://object/task_1")))
    inbox.queue(first, for: "window-a")
    inbox.queue(second, for: "window-a")
    inbox.queue(first, for: "window-b")
    #expect(inbox.take(for: "window-a") == [first, second])
    #expect(inbox.take(for: "window-a").isEmpty)
    inbox.drop("window-b")
    #expect(inbox.take(for: "window-b").isEmpty)
  }
}
