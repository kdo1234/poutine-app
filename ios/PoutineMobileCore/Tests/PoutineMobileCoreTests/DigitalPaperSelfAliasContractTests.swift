import Foundation
import Testing
@testable import PoutineMobileCore

// Swift half of shared/contracts/person/self-alias-cases.json. The TS rule is
// currentUserReferencePersonId (src/domain/selfAliasContract.test.ts). An empty
// personId is nil here and "" in TypeScript.

private struct SelfAliasContract: Decodable {
  struct Case: Decodable {
    var name: String
    var value: String
    var currentUserId: String
    var personId: String
  }

  var cases: [Case]
}

@Suite("DigitalPaperSelfAliasContractTests")
struct DigitalPaperSelfAliasContractTests {
  @Test func acceptsTheSameStringsAsCurrentUserReferencePersonId() throws {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent() // PoutineMobileCoreTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // PoutineMobileCore
      .deletingLastPathComponent() // ios
      .deletingLastPathComponent() // repo root
      .appendingPathComponent("shared/contracts/person/self-alias-cases.json")
    let contract = try JSONDecoder().decode(SelfAliasContract.self, from: Data(contentsOf: url))
    #expect(!contract.cases.isEmpty)
    for entry in contract.cases {
      let expected: String? = entry.personId.isEmpty ? nil : entry.personId
      #expect(
        digitalPageCurrentUserAliasPersonId(entry.value, currentUserId: entry.currentUserId) == expected,
        "\(entry.name)"
      )
    }
  }
}
