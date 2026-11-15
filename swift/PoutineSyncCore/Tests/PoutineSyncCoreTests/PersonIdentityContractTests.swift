import Foundation
import PoutineJSHostJSC
import Testing
@testable import PoutineSyncCore

// Swift half of shared/contracts/person/*.json. These calls go through the
// TypeScript bundle (PersonIdentity), so a Swift-only copy of the rules fails
// here. The TS rules assert the same cases (src/domain/personEmail.test.ts,
// personIds.test.ts, personAutoMerge.test.ts).

private let identity = PersonIdentity(runtime: JSCBundleRuntime.factory)

private let peopleContracts = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineSyncCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineSyncCore
  .deletingLastPathComponent() // swift
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/person")

private struct EmailContract: Decodable {
  struct Case: Decodable {
    var name: String
    var input: String
    var email: String?
    var mailboxKey: String?
  }

  var cases: [Case]
}

private struct IdContract: Decodable {
  struct EmailBorn: Decodable {
    var email: String
    var vaultId: String
    var id: String
  }

  struct IsEmailBorn: Decodable {
    var id: String
    var expected: Bool
  }

  struct Person: Decodable {
    var id: String
    var createdAt: String
  }

  struct Survivor: Decodable {
    var name: String
    var people: [Person]
    var survivor: String
  }

  var emailBornIds: [EmailBorn]
  var isEmailBorn: [IsEmailBorn]
  var survivors: [Survivor]
}

private func load<T: Decodable>(_ name: String, as _: T.Type) throws -> T {
  try JSONDecoder().decode(T.self, from: Data(contentsOf: peopleContracts.appendingPathComponent(name)))
}

@Suite("Person identity contract (shared/contracts/person)")
struct PersonIdentityContractTests {
  @Test func emailNormalizationMatchesTheSharedCases() throws {
    let contract = try load("email-normalization.json", as: EmailContract.self)
    #expect(!contract.cases.isEmpty)
    for entry in contract.cases {
      #expect(identity.normalizeEmail(entry.input) == (entry.email ?? ""), "\(entry.name)")
      #expect(identity.mailboxKey(entry.input) == (entry.mailboxKey ?? ""), "\(entry.name)")
    }
  }

  @Test func emailBornIdsMatchTheSharedCases() throws {
    let contract = try load("person-ids.json", as: IdContract.self)
    for entry in contract.emailBornIds {
      #expect(identity.emailBornPersonId(email: entry.email, vaultId: entry.vaultId) == entry.id, "\(entry.email)")
    }
    for entry in contract.isEmailBorn {
      #expect(identity.isEmailBornPersonId(entry.id) == entry.expected, "\(entry.id)")
    }
  }

  @Test func survivorRuleMatchesTheSharedCasesUnderEveryOrder() throws {
    let contract = try load("person-ids.json", as: IdContract.self)
    for entry in contract.survivors {
      let people = entry.people.map { PersonIdentity.SurvivorCandidate(id: $0.id, createdAt: $0.createdAt) }
      #expect(identity.survivor(people) == entry.survivor, "\(entry.name)")
      #expect(identity.survivor(people.reversed()) == entry.survivor, "\(entry.name) reversed")
    }
  }

  @Test func randomIdsAreValidAndNotEmailBorn() {
    let id = identity.randomPersonId(existing: ["person_00000000"])
    #expect(id.range(of: "^person_[a-z0-9]{8}$", options: .regularExpression) != nil)
    #expect(id != "person_00000000")
    #expect(!identity.isEmailBornPersonId(id))
  }
}
