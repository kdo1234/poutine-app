import Foundation
import PoutineSyncCore
import Testing

private struct InboxVectors: Decodable {
  struct Case: Decodable {
    var name: String
    var text: String
    var ids: [String]?
    var unreadable: Bool?
  }
  var cases: [Case]
}

/// shared/contracts/conflict-inbox/cases.json — the same cases as parseConflictInbox.
@Test func conflictInboxFileFollowsTheSharedCases() throws {
  let vectors = try JSONDecoder().decode(
    InboxVectors.self, from: Data(contentsOf: repoFile("shared/contracts/conflict-inbox/cases.json")))
  #expect(!vectors.cases.isEmpty)
  for testCase in vectors.cases {
    if testCase.unreadable == true {
      #expect(throws: ConflictInboxError.self, "\(testCase.name)") {
        _ = try ConflictInboxFile.entries(fromText: testCase.text)
      }
    } else {
      let ids = (try? ConflictInboxFile.entries(fromText: testCase.text).map(\.id)) ?? ["unreadable"]
      #expect(ids == testCase.ids, "\(testCase.name)")
    }
  }
}

@Test func conflictInboxFileKeepsUnknownKeysAcrossARewrite() throws {
  let text = try #require(try JSONSerialization.data(withJSONObject: [[
    "id": "a:n.toml", "objectPath": "n.toml", "objectType": "task", "device": "d",
    "autoMergedFields": [String](), "pendingFields": [String](), "lifecycle": "temporary",
    "detectedAt": "2026-01-01T00:00:00.000Z", "extra": ["k": 1],
  ]]) as Data?)
  let entries = try ConflictInboxFile.entries(fromText: String(decoding: text, as: UTF8.self))
  let again = try ConflictInboxFile.entries(fromText: String(decoding: try ConflictInboxFile.encoded(entries), as: UTF8.self))
  #expect(again.map(\.id) == ["a:n.toml"])
  #expect(String(decoding: try ConflictInboxFile.encoded(again), as: UTF8.self).contains("\"extra\""))
}
