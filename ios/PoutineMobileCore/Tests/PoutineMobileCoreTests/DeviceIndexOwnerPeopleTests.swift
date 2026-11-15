import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore
import PoutineSyncCore

// KIND-3, READ-1, READ-7: the iPad paper editor reads people through the device index owner's
// native entry point (`DeviceIndexOwner.resolvePerson` / `people(ids:)` / `personPage`, the
// same registered operations the web views send, run by the owner's JavaScriptCore readers),
// never from the vault's person files; and it fails closed when the owner can't answer.

/// The shared resolver cases (TS: src/domain/personResolver.test.ts), run here through the owner.
private let resolutionContract = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineMobileCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/person/person-resolution.json")

private struct ResolutionContract: Decodable {
  struct Person: Decodable {
    var id: String
    var firstName: String
    var lastName: String?
    var emails: [String]?
    var mergedIds: [String]?
    var favorite: Bool?
    var createdAt: String?
  }

  struct Expected: Decodable {
    var status: String
    var id: String?
    var ids: [String]?
    var via: String?
  }

  struct Case: Decodable {
    var query: String
    var expected: Expected
  }

  var currentUserId: String
  var people: [Person]
  var cases: [Case]
}

private func tomlString(_ value: String) -> String {
  "\"\(value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\""))\""
}

private func personToml(id: String, firstName: String, lastName: String = "", emails: [String] = [], mergedIds: [String] = [], favorite: Bool = false, createdAt: String = "2026-01-01T00:00:00.000Z") -> String {
  var lines = [
    "format = \"poutine.person.v1\"",
    "id = \(tomlString(id))",
    "createdAt = \(createdAt)",
    "updatedAt = \(createdAt)",
    "pinned = false",
    "archived = false",
    "firstName = \(tomlString(firstName))",
    "lastName = \(tomlString(lastName))",
    "favorite = \(favorite)",
  ]
  if !emails.isEmpty {
    lines.append("emails = [\(emails.map(tomlString).joined(separator: ", "))]")
    lines.append("primaryEmail = \(tomlString(emails[0]))")
  }
  if !mergedIds.isEmpty { lines.append("mergedIds = [\(mergedIds.map(tomlString).joined(separator: ", "))]") }
  return lines.joined(separator: "\n") + "\n"
}

/// A bootstrapped vault with a stamped id and an owner (over a temporary index folder) that indexes only it.
private struct PeopleFixture {
  let folder: URL
  let root: URL
  let owner: DeviceIndexOwner

  static func make(_ vaultId: String) async throws -> PeopleFixture {
    let base = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-owner-people-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    let folder = URL(fileURLWithPath: DeviceIndexOwner.canonical(base.path), isDirectory: true)
    let root = folder.appendingPathComponent("vault", isDirectory: true)
    let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: root, repoId: vaultId, deviceId: "ipad_people_test", deviceName: "iPad")
    _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: vaultId, deviceId: "ipad_people_test")
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\ncreatedAt: \"2026-09-01T00:00:00.000Z\"\nname: Test\nsystemPrompt: \"\"\n"
      .write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    let rootPath = DeviceIndexOwner.canonical(root.path)
    let owner = DeviceIndexOwner(environment: DeviceIndexOwnerEnvironment(
      engine: .init(folder: folder.appendingPathComponent("index"), runtime: PoutineMobileJSRuntime.factory),
      isVaultRoot: { $0 == rootPath }
    ))
    owner.observeWriteQueues()
    return PeopleFixture(folder: folder, root: URL(fileURLWithPath: rootPath, isDirectory: true), owner: owner)
  }

  var rootPath: String { root.path }

  /// Writes person files through the vault's write queue and waits until the owner indexed them.
  func write(_ files: [(id: String, text: String)]) async throws {
    _ = await owner.vaultReady(root: rootPath)
    try await VaultWriteQueue.forVault(root).batch(files.map { .write(path: "person/\($0.id).toml", text: $0.text) }, source: .localNative)
    _ = await owner.indexed(root: rootPath)
  }

  func remove() {
    try? FileManager.default.removeItem(at: folder)
  }
}

/// Polls `condition` on the main actor (the directory's answers arrive asynchronously).
@MainActor
private func eventually(_ condition: () -> Bool) async -> Bool {
  for _ in 0..<500 {
    if condition() { return true }
    try? await Task.sleep(nanoseconds: 10_000_000)
  }
  return condition()
}

/// Holds the first flush that takes a vault's queued writes (`DeviceIndexOwner.setFlushClaimedHook`) until released.
private actor FlushGate {
  private var held = false
  private var released = false
  private var heldWaiters: [CheckedContinuation<Void, Never>] = []
  private var releaseWaiters: [CheckedContinuation<Void, Never>] = []

  func hold() async {
    guard !held else { return }
    held = true
    for waiter in heldWaiters { waiter.resume() }
    heldWaiters = []
    guard !released else { return }
    await withCheckedContinuation { releaseWaiters.append($0) }
  }

  func waitUntilHeld() async {
    guard !held else { return }
    await withCheckedContinuation { heldWaiters.append($0) }
  }

  func release() {
    released = true
    for waiter in releaseWaiters { waiter.resume() }
    releaseWaiters = []
  }
}

@MainActor
private final class ChangeCounter {
  var count = 0
}

/// An owner that answers `unavailable` until `ready` (a vault still building), then one person.
private final class NotReadyYetReads: DigitalPaperPersonReads, Sendable {
  private let riley = IndexedPerson(id: "person_riley0001", firstName: "Riley", lastName: "Example")

  private struct State {
    var handlers: [UUID: @Sendable () -> Void] = [:]
    var readyFlag = false
    var askedCount = 0
  }
  private let state = Mutex(State())
  var ready: Bool {
    get { state.withLock { s in s.readyFlag } }
    set { state.withLock { s in s.readyFlag = newValue } }
  }

  var asked: Int { state.withLock { s in s.askedCount } }

  private func ask() -> Bool {
    state.withLock { s in
      s.askedCount += 1
      return s.readyFlag
    }
  }

  func broadcast() {
    for handler in state.withLock({ s in Array(s.handlers.values) }) { handler() }
  }

  func resolvePerson(_ text: String, currentUserId: String, root: String, client: String) async -> IndexedPersonResolution {
    guard ask() else { return .unavailable("not built yet") }
    return text == "Riley" ? .resolved(id: riley.id, via: "first-name", person: riley) : .none
  }

  func people(ids: [String], root: String, client: String) async -> IndexedPeopleAnswer {
    guard ask() else { return .unavailable("not built yet") }
    return .people(ids.contains(riley.id) ? [riley] : [])
  }

  func personRedirects(ids: [String], root: String, client: String) async -> [String: String]? {
    guard ask() else { return nil }
    return [:]
  }

  func personPage(limit: Int, root: String, client: String) async -> IndexedPeopleAnswer {
    guard ask() else { return .unavailable("not built yet") }
    return .people([riley])
  }

  func observePeopleChanges(_ handler: @escaping @Sendable () -> Void) -> UUID {
    let id = UUID()
    state.withLock { s in s.handlers[id] = handler }
    return id
  }

  func stopObservingPeopleChanges(_ id: UUID) {
    _ = state.withLock { s in s.handlers.removeValue(forKey: id) }
  }

  func cancelClient(_ client: String) {}
}

@Suite(.serialized) struct DeviceIndexOwnerPeopleSuite {
  @Test func resolvesEverySharedContractCaseThroughTheOwner() async throws {
    let contract = try JSONDecoder().decode(ResolutionContract.self, from: Data(contentsOf: resolutionContract))
    let fixture = try await PeopleFixture.make("vault_people_contract")
    defer { fixture.remove() }
    try await fixture.write(contract.people.map { person in
      (person.id, personToml(id: person.id, firstName: person.firstName, lastName: person.lastName ?? "", emails: person.emails ?? [], mergedIds: person.mergedIds ?? [], favorite: person.favorite ?? false, createdAt: person.createdAt ?? "2026-01-01T00:00:00.000Z"))
    })
    #expect(!contract.cases.isEmpty)
    var seen = Set<String>()
    for entry in contract.cases {
      let answer = await fixture.owner.resolvePerson(entry.query, currentUserId: contract.currentUserId, root: fixture.rootPath, client: "people-test")
      switch answer {
      case .resolved(let id, let via, let person):
        #expect(entry.expected.status == "resolved", "\(entry.query): \(answer)")
        #expect(id == entry.expected.id, "\(entry.query)")
        #expect(via == entry.expected.via, "\(entry.query)")
        // The resolved person's row comes with the answer (its current name is the label).
        #expect(person?.id == id, "\(entry.query)")
        seen.insert("resolved:\(via)")
      case .ambiguous(let ids, let via):
        #expect(entry.expected.status == "ambiguous", "\(entry.query): \(answer)")
        #expect(ids == entry.expected.ids, "\(entry.query)")
        #expect(via == entry.expected.via, "\(entry.query)")
        #expect(answer.resolvedId == nil)
        seen.insert("ambiguous:\(via)")
      case .none:
        #expect(entry.expected.status == "none", "\(entry.query): \(answer)")
        seen.insert("none")
      case .unavailable(let message):
        Issue.record("\(entry.query): the owner could not answer: \(message)")
      }
    }
    // Exact name, unique first name, prefix, fuzzy, ambiguous and the me alias all ran.
    for step in ["resolved:me", "resolved:email", "resolved:name", "resolved:first-name", "resolved:prefix", "resolved:fuzzy", "resolved:redirect", "ambiguous:name", "ambiguous:prefix", "ambiguous:fuzzy", "none"] {
      #expect(seen.contains(step), "\(step)")
    }
  }

  /// Read-your-writes when the queue's own flush took the writes first: `indexed` waits for them
  /// even while that flush has not yet been scheduled past taking them (a batch's paths used to be
  /// off the queue and not yet on the vault's chain, so `indexed` returned before they were read).
  @Test func indexedWaitsForWritesAnEarlierFlushTook() async throws {
    let fixture = try await PeopleFixture.make("vault_people_flush")
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let gate = FlushGate()
    fixture.owner.setFlushClaimedHook { _ in await gate.hold() }
    try await VaultWriteQueue.forVault(fixture.root).batch([.write(path: "person/person_riley0001.toml", text: personToml(id: "person_riley0001", firstName: "Riley", lastName: "Example"))], source: .localNative)
    // The flush the queue's change event started has taken the write and is held there.
    await gate.waitUntilHeld()
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    let answer = await fixture.owner.resolvePerson("Riley", currentUserId: "", root: fixture.rootPath, client: "people-test")
    let people = await fixture.owner.people(ids: ["person_riley0001"], root: fixture.rootPath, client: "people-test")
    await gate.release()
    fixture.owner.setFlushClaimedHook(nil)
    #expect(answer.resolvedId == "person_riley0001", "\(answer)")
    guard case .people(let found) = people else {
      Issue.record("the owner did not answer: \(people)")
      return
    }
    #expect(found.map(\.displayName) == ["Riley Example"])
  }

  @Test @MainActor func labelsComeFromTheIdAndFollowARename() async throws {
    let fixture = try await PeopleFixture.make("vault_people_rename")
    defer { fixture.remove() }
    try await fixture.write([("person_riley0001", personToml(id: "person_riley0001", firstName: "Riley", lastName: "Example"))])
    let changes = ChangeCounter()
    let directory = DigitalPaperPersonDirectory(reads: fixture.owner, root: fixture.rootPath, currentUserId: "") { changes.count += 1 }
    defer { directory.close() }

    // Unknown until the owner answers (render time asks; nothing is guessed meanwhile).
    #expect(directory.displayName(forId: "person_riley0001") == nil)
    #expect(await eventually { directory.displayName(forId: "person_riley0001") == "Riley Example" })
    #expect(changes.count >= 1)
    // Checked by id: an id nobody holds is absent once the owner says so.
    #expect(directory.personExists("person_nobody00") == nil)
    #expect(await eventually { directory.personExists("person_nobody00") == false })
    #expect(directory.personExists("person_riley0001") == true)

    // A rename through the write queue: the owner's broadcast refetches the label.
    try await fixture.write([("person_riley0001", personToml(id: "person_riley0001", firstName: "Robin", lastName: "Example"))])
    #expect(await eventually { directory.displayName(forId: "person_riley0001") == "Robin Example" })

    // A cached text resolution is asked again after a person change too.
    #expect(directory.cachedResolution(for: "robin") == nil)
    #expect(await eventually { directory.cachedResolution(for: "robin")?.resolvedId == "person_riley0001" })
    try await fixture.write([("person_robin0002", personToml(id: "person_robin0002", firstName: "Robin", lastName: "Other"))])
    #expect(await eventually {
      if case .ambiguous(let ids, "first-name")? = directory.cachedResolution(for: "robin") { return ids == ["person_riley0001", "person_robin0002"] }
      return false
    })
  }

  /// A row written before a merge synced names the merged-away id: it is the survivor (shown by
  /// the survivor's name, and it exists), so the editor never offers "Add person" for it.
  @Test @MainActor func aMergedAwayIdIsItsSurvivor() async throws {
    let fixture = try await PeopleFixture.make("vault_people_merged")
    defer { fixture.remove() }
    try await fixture.write([("person_sam00001", personToml(id: "person_sam00001", firstName: "Sam", lastName: "Survivor", mergedIds: ["person_lost0001"]))])
    let directory = DigitalPaperPersonDirectory(reads: fixture.owner, root: fixture.rootPath, currentUserId: "") {}
    defer { directory.close() }
    #expect(directory.personExists("person_lost0001") == nil)
    #expect(await eventually { directory.personExists("person_lost0001") == true })
    #expect(directory.displayName(forId: "person_lost0001") == "Sam Survivor")
    #expect(await eventually { directory.personExists("person_nobody00") == false })
  }

  @Test @MainActor func resolvesAtTheChoosingMomentAndStoresAnIdOnlyForOneMatch() async throws {
    let fixture = try await PeopleFixture.make("vault_people_choose")
    defer { fixture.remove() }
    try await fixture.write([
      ("person_me000001", personToml(id: "person_me000001", firstName: "Kim", lastName: "Morgan")),
      ("person_casey001", personToml(id: "person_casey001", firstName: "Casey", lastName: "Morgan")),
      ("person_casey002", personToml(id: "person_casey002", firstName: "Casey", lastName: "Morgan")),
      ("person_taylor01", personToml(id: "person_taylor01", firstName: "Taylor", favorite: true)),
    ])
    let directory = DigitalPaperPersonDirectory(reads: fixture.owner, root: fixture.rootPath, currentUserId: "person_me000001") {}
    defer { directory.close() }
    #expect(await directory.resolve("me").resolvedId == "person_me000001")
    #expect(await directory.resolve("Kim Morgan").resolvedId == "person_me000001")
    #expect(await directory.resolve("tay").resolvedId == "person_taylor01")
    #expect(await directory.resolve("Talor").resolvedId == "person_taylor01")
    #expect(await directory.resolve("Casey Morgan") == .ambiguous(ids: ["person_casey001", "person_casey002"], via: "name"))
    #expect(await directory.resolve("Nobody At All") == IndexedPersonResolution.none)
    // A resolved answer carries the person, so its label shows without another read.
    #expect(directory.displayName(forId: "person_taylor01") == "Taylor")

    // A chooser's bounded page: favourites first, then by name.
    guard case .people(let page) = await directory.loadPage() else {
      Issue.record("the owner did not answer the page")
      return
    }
    #expect(page.map(\.id) == ["person_taylor01", "person_casey001", "person_casey002", "person_me000001"])
  }

  @Test @MainActor func failsClosedWhenThereIsNoOwner() async {
    let directory = DigitalPaperPersonDirectory(reads: nil, root: "/nowhere", currentUserId: "person_me000001") {}
    defer { directory.close() }
    // Even "me" is not resolved: nothing is guessed while the index can't answer.
    guard case .unavailable = await directory.resolve("me") else {
      Issue.record("resolved without an owner")
      return
    }
    #expect(directory.cachedResolution(for: "me")?.resolvedId == nil)
    #expect(directory.displayName(forId: "person_me000001") == nil)
    #expect(directory.personExists("person_me000001") == nil)
    guard case .unavailable = await directory.loadPage() else {
      Issue.record("a page without an owner")
      return
    }
  }

  @Test @MainActor func failsClosedForAVaultTheOwnerCannotAnswerFor() async throws {
    let fixture = try await PeopleFixture.make("vault_people_unavailable")
    defer { fixture.remove() }
    try await fixture.write([("person_riley0001", personToml(id: "person_riley0001", firstName: "Riley"))])
    // A folder the owner does not index (its person files exist; they are never read here).
    let other = fixture.folder.appendingPathComponent("other", isDirectory: true)
    try FileManager.default.createDirectory(at: other.appendingPathComponent("person"), withIntermediateDirectories: true)
    try personToml(id: "person_riley0001", firstName: "Riley").write(to: other.appendingPathComponent("person/person_riley0001.toml"), atomically: true, encoding: .utf8)
    guard case .unavailable = await fixture.owner.resolvePerson("Riley", currentUserId: "", root: other.path, client: "people-test") else {
      Issue.record("an unindexed folder resolved")
      return
    }
    guard case .unavailable = await fixture.owner.people(ids: ["person_riley0001"], root: other.path, client: "people-test") else {
      Issue.record("an unindexed folder answered people")
      return
    }
    let directory = DigitalPaperPersonDirectory(reads: fixture.owner, root: other.path, currentUserId: "") {}
    defer { directory.close() }
    #expect(directory.displayName(forId: "person_riley0001") == nil)
    try? await Task.sleep(nanoseconds: 200_000_000)
    // Unknown, not absent: no "Add person" is offered for an id the owner could not check.
    #expect(directory.personExists("person_riley0001") == nil)
    #expect(directory.displayName(forId: "person_riley0001") == nil)
  }

  @Test @MainActor func answersOnceTheOwnerBecomesReadyAfterSayingItCannot() async {
    let reads = NotReadyYetReads()
    let changes = ChangeCounter()
    let directory = DigitalPaperPersonDirectory(reads: reads, root: "/vault", currentUserId: "") { changes.count += 1 }
    defer { directory.close() }
    // Not built yet: unknown, never absent and never guessed.
    #expect(directory.displayName(forId: "person_riley0001") == nil)
    #expect(directory.cachedResolution(for: "Riley") == nil)
    #expect(await eventually { reads.asked >= 2 })
    try? await Task.sleep(nanoseconds: 50_000_000)
    #expect(directory.personExists("person_riley0001") == nil)
    guard case .unavailable? = directory.cachedResolution(for: "Riley") else {
      Issue.record("an unready owner's answer was not unavailable")
      return
    }
    // The vault becomes readable (the owner broadcasts `*`): every unknown answer is asked again.
    reads.ready = true
    reads.broadcast()
    #expect(await eventually { directory.displayName(forId: "person_riley0001") == "Riley Example" })
    #expect(await eventually { directory.cachedResolution(for: "Riley")?.resolvedId == "person_riley0001" })
    #expect(changes.count >= 2)
  }

  @Test func unpacksTheWirePackingOfALargeAnswer() throws {
    let rows = (0..<20).map { "[\"person_p\($0)\", \"Sample\($0)\", {\"__poutineUndefined\": 1}]" }.joined(separator: ",")
    let read = NativeIndexRead(outcomeJson: "{\"ok\": true, \"value\": {\"__poutinePacked\": 1, \"columns\": [\"id\", \"firstName\", \"lastName\"], \"rows\": [\(rows)]}}")
    let decoded = try #require(read.decoded([[String: String]].self))
    #expect(decoded.count == 20)
    #expect(decoded[3] == ["id": "person_p3", "firstName": "Sample3"])
    #expect(NativeIndexRead(outcomeJson: "{\"ok\":false,\"reason\":\"unavailable\"}") == .unavailable("unavailable"))
  }
}
