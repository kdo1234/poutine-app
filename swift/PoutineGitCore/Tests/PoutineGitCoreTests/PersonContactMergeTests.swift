import Foundation
@testable import PoutineGitCore
import Testing

// A person's contact fields (people-email-keyed.md §2.2) are designed to merge with the
// field-level resolver: flat `emails`/`mergedIds` arrays set-merge, the
// `[external]` table merges as dotted keys, and two devices that import the
// same address mint the same email-born id — the same path — so their
// add/add collapses without a conflict.
@Suite("person contact fields structured merge")
struct PersonContactMergeTests {
  init() {
    TestJSRuntime.install()
  }

  private let path = "person/person_e_hamzehcbg6r4c754.toml"

  private func person(createdAt: String, updatedAt: String, emails: [String], mergedIds: [String] = [], fetchedAt: String) -> String {
    let list = { (values: [String]) in "[" + values.map { "\"\($0)\"" }.joined(separator: ", ") + "]" }
    var lines = [
      "format = \"poutine.person.v1\"",
      "id = \"person_e_hamzehcbg6r4c754\"",
      "createdAt = \(createdAt)",
      "updatedAt = \(updatedAt)",
      "pinned = false",
      "archived = false",
      "firstName = \"Alex\"",
      "lastName = \"Kim\"",
      "favorite = false",
      "emails = \(list(emails))",
      "primaryEmail = \"\(emails[0])\"",
    ]
    if !mergedIds.isEmpty { lines.append("mergedIds = \(list(mergedIds))") }
    lines += ["", "[external]", "source = \"rest\"", "fetchedAt = \(fetchedAt)", ""]
    return lines.joined(separator: "\n")
  }

  /// The merged file read again by the merge engine's reader (strict: one header per table).
  private func fields(_ text: String) throws -> [String: String] {
    try #require(TomlMergeTestSupport.fields(text, path: path))
  }

  @Test func concurrentImportOfTheSameEmailMergesWithoutConflict() throws {
    let ours = person(createdAt: "2026-09-25T10:00:00.000Z", updatedAt: "2026-09-25T10:00:00.000Z", emails: ["alex.kim@example.com"], fetchedAt: "2026-09-25T10:00:00.000Z")
    let theirs = person(
      createdAt: "2026-09-25T11:00:00.000Z",
      updatedAt: "2026-09-25T11:00:00.000Z",
      emails: ["alex.kim@example.com", "alex@kim.dev"],
      mergedIds: ["person_alex_kim"],
      fetchedAt: "2026-09-25T11:00:00.000Z"
    )
    let result = PoutineConflictResolver.mergeWorkspaceObject(path: path, objectType: "person", base: "", ours: ours, theirs: theirs)
    guard case let .merged(text) = result else {
      Issue.record("expected a clean merge, got \(result)")
      return
    }
    // Reparse the merged file (a key appended under `[external]` would read as
    // `external.mergedIds`, a second `[external]` header would not parse) and compare every field.
    #expect(try fields(text) == [
      "format": "\"poutine.person.v1\"",
      "id": "\"person_e_hamzehcbg6r4c754\"",
      "createdAt": "2026-09-25T10:00:00.000Z",
      "updatedAt": "2026-09-25T11:00:00.000Z",
      "pinned": "false",
      "archived": "false",
      "firstName": "\"Alex\"",
      "lastName": "\"Kim\"",
      "favorite": "false",
      "emails": "[\"alex.kim@example.com\", \"alex@kim.dev\"]",
      "primaryEmail": "\"alex.kim@example.com\"",
      "mergedIds": "[\"person_alex_kim\"]",
      "external.source": "\"rest\"",
      "external.fetchedAt": "2026-09-25T11:00:00.000Z",
    ])
    #expect(text.components(separatedBy: "[external]").count == 2)
  }

  @Test func emailsAddedOnTwoDevicesSetMerge() throws {
    let base = person(createdAt: "2026-09-25T10:00:00.000Z", updatedAt: "2026-09-25T10:00:00.000Z", emails: ["alex.kim@example.com"], fetchedAt: "2026-09-25T10:00:00.000Z")
    let ours = person(createdAt: "2026-09-25T10:00:00.000Z", updatedAt: "2026-09-25T12:00:00.000Z", emails: ["alex.kim@example.com", "a@work.example"], fetchedAt: "2026-09-25T10:00:00.000Z")
    let theirs = person(createdAt: "2026-09-25T10:00:00.000Z", updatedAt: "2026-09-25T13:00:00.000Z", emails: ["alex.kim@example.com", "alex@kim.dev"], fetchedAt: "2026-09-25T13:00:00.000Z")
    let result = PoutineConflictResolver.mergeWorkspaceObject(path: path, objectType: "person", base: base, ours: ours, theirs: theirs)
    guard case let .merged(text) = result else {
      Issue.record("expected a clean merge, got \(result)")
      return
    }
    let merged = try fields(text)
    #expect(merged["emails"] == "[\"alex.kim@example.com\", \"a@work.example\", \"alex@kim.dev\"]")
    #expect(merged["updatedAt"] == "2026-09-25T13:00:00.000Z")
    #expect(merged["external.fetchedAt"] == "2026-09-25T13:00:00.000Z")
    #expect(merged["external.source"] == "\"rest\"")
    #expect(merged.keys.filter { $0.hasPrefix("external.") }.sorted() == ["external.fetchedAt", "external.source"])
  }
}
