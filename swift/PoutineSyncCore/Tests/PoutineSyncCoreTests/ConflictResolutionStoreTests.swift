import Foundation
import PoutineFileProtection
import Testing
@testable import PoutineSyncCore

@Suite struct ConflictResolutionStoreSuite {
  private func record(_ device: String, _ at: String, value: String) -> ConflictResolutionRecord {
    ConflictResolutionRecord(objectPath: "tasks/a.toml", field: "title", resolvedValue: value, decision: "keepRemote", deviceId: device, at: at)
  }

  @Test func keyIsStableContentSensitiveAndOrderIndependent() {
    let k1 = ConflictResolutionStore.key(objectPath: "tasks/a.toml", field: "title", local: "l", remote: "r")
    #expect(k1 == ConflictResolutionStore.key(objectPath: "tasks/a.toml", field: "title", local: "l", remote: "r"))
    // Order-independent: A-vs-B and B-vs-A must hash the same so both peers converge.
    #expect(k1 == ConflictResolutionStore.key(objectPath: "tasks/a.toml", field: "title", local: "r", remote: "l"))
    #expect(k1 != ConflictResolutionStore.key(objectPath: "tasks/a.toml", field: "title", local: "l", remote: "different"))
    #expect(k1 != ConflictResolutionStore.key(objectPath: "tasks/b.toml", field: "title", local: "l", remote: "r"))
  }

  @Test func putKeepsTheLaterRecordThenHigherDeviceIdOnTie() {
    var store = ConflictResolutionStore()
    store.put(record("A", "2026-06-15T10:00:00Z", value: "early"), forKey: "k")
    store.put(record("A", "2026-06-15T09:00:00Z", value: "older"), forKey: "k") // older → ignored
    #expect(store.record(forKey: "k")?.resolvedValue == "early")
    store.put(record("Z", "2026-06-15T10:00:00Z", value: "tieHigherDevice"), forKey: "k") // tie, Z > A
    #expect(store.record(forKey: "k")?.resolvedValue == "tieHigherDevice")
  }

  @Test func mergedUnionIsDeterministicAndOrderIndependent() {
    var a = ConflictResolutionStore()
    a.put(record("A", "2026-06-15T10:00:00Z", value: "fromA"), forKey: "shared")
    a.put(record("A", "2026-06-15T10:00:00Z", value: "onlyA"), forKey: "ka")
    var b = ConflictResolutionStore()
    b.put(record("B", "2026-06-15T11:00:00Z", value: "fromB-newer"), forKey: "shared") // newer
    b.put(record("B", "2026-06-15T10:00:00Z", value: "onlyB"), forKey: "kb")

    let ab = ConflictResolutionStore.merged(a, b)
    let ba = ConflictResolutionStore.merged(b, a)
    #expect(ab == ba) // order-independent
    #expect(ab.record(forKey: "shared")?.resolvedValue == "fromB-newer") // newer wins
    #expect(ab.record(forKey: "ka")?.resolvedValue == "onlyA")
    #expect(ab.record(forKey: "kb")?.resolvedValue == "onlyB")
  }

  /// SYNC-1: two records for one key with the same `(at, deviceId)` but different values (a device
  /// that resolved twice within one timestamp) must pick the same winner on every peer, whatever
  /// order the stores merge in.
  @Test func sameTimeAndDeviceTieBreaksOnTheRecordValues() {
    let first = record("A", "2026-06-15T10:00:00Z", value: "alpha")
    let second = record("A", "2026-06-15T10:00:00Z", value: "beta")
    #expect(first.supersedes(second) != second.supersedes(first))
    var a = ConflictResolutionStore()
    a.put(first, forKey: "k")
    var b = ConflictResolutionStore()
    b.put(second, forKey: "k")
    #expect(ConflictResolutionStore.merged(a, b) == ConflictResolutionStore.merged(b, a))
    var oneOrder = ConflictResolutionStore()
    oneOrder.put(first, forKey: "k")
    oneOrder.put(second, forKey: "k")
    var otherOrder = ConflictResolutionStore()
    otherOrder.put(second, forKey: "k")
    otherOrder.put(first, forKey: "k")
    #expect(oneOrder == otherOrder)
    // A removal (nil) and a value, and records differing only in decision, also order strictly.
    let removal = ConflictResolutionRecord(objectPath: "tasks/a.toml", field: "title", resolvedValue: nil, decision: "keepRemote", deviceId: "A", at: "2026-06-15T10:00:00.000Z")
    #expect(removal.supersedes(first) != first.supersedes(removal))
    let manual = ConflictResolutionRecord(objectPath: "tasks/a.toml", field: "title", resolvedValue: "alpha", decision: "manual", deviceId: "A", at: "2026-06-15T10:00:00.000Z")
    #expect(manual.supersedes(first) != first.supersedes(manual))
    #expect(!first.supersedes(first))
  }

  /// SYNC-1: Swift's `String <` treats canonically equivalent strings (NFC "é" and NFD "e\u{301}")
  /// as equal, so sorting them kept the input order and A-vs-B keyed differently from B-vs-A.
  /// Keys and tie-breaks compare by code points.
  @Test func keyAndTieBreakCompareByCodePointsNotCanonicalEquivalence() {
    let nfc = "caf\u{E9}"
    let nfd = "cafe\u{301}"
    #expect(nfc == nfd) // Swift String equality is canonical equivalence
    let ab = ConflictResolutionStore.key(objectPath: "tasks/a.toml", field: "title", local: nfc, remote: nfd)
    let ba = ConflictResolutionStore.key(objectPath: "tasks/a.toml", field: "title", local: nfd, remote: nfc)
    #expect(ab == ba)
    let byNFC = ConflictResolutionRecord(objectPath: "tasks/a.toml", field: "title", resolvedValue: "x", decision: "keepRemote", deviceId: nfc, at: "2026-06-15T10:00:00.000Z")
    let byNFD = ConflictResolutionRecord(objectPath: "tasks/a.toml", field: "title", resolvedValue: "x", decision: "keepRemote", deviceId: nfd, at: "2026-06-15T10:00:00.000Z")
    #expect(byNFC.supersedes(byNFD) != byNFD.supersedes(byNFC))
    let valueNFC = record("A", "2026-06-15T10:00:00Z", value: nfc)
    let valueNFD = record("A", "2026-06-15T10:00:00Z", value: nfd)
    #expect(valueNFC.supersedes(valueNFD) != valueNFD.supersedes(valueNFC))
  }

  @Test func roundTripsToDisk() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("res-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    var store = ConflictResolutionStore()
    store.put(record("A", "2026-06-15T10:00:00Z", value: "v"), forKey: "k")
    try store.save(repoPath: tmp)
    #expect(try ConflictResolutionStore.load(repoPath: tmp).record(forKey: "k")?.resolvedValue == "v")
  }

  @Test func aChatsResolutionRecordSurvivesAPrune() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("res-chat-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp.appendingPathComponent("chat"), withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    try Data("{}".utf8).write(to: tmp.appendingPathComponent("chat/chat_a.json"))
    var store = ConflictResolutionStore()
    let chat = ConflictResolutionRecord(objectPath: "chat/chat_a.json", field: "title", resolvedValue: "v", decision: "manual", deviceId: "A", at: "2026-06-15T10:00:00.000Z")
    let gone = ConflictResolutionRecord(objectPath: "nowhere/x.toml", field: "title", resolvedValue: "v", decision: "manual", deviceId: "A", at: "2026-06-15T10:00:00.000Z")
    store.put(chat, forKey: "chat")
    store.put(gone, forKey: "gone")
    let pruned = store.pruned(repoPath: tmp)
    #expect(pruned.record(forKey: "chat") != nil)
    #expect(pruned.record(forKey: "gone") == nil)
  }
}

@Suite struct UtcTimestampSuite {
  @Test func writesAndReadsMillisecondsOnly() throws {
    let date = Date(timeIntervalSince1970: 1_791_870_929.123)
    #expect(UtcTimestamp.string(from: date) == "2026-10-13T05:55:29.123Z")
    #expect(abs((UtcTimestamp.date(from: "2026-10-13T05:55:29.123Z") ?? .distantPast).timeIntervalSince(date)) < 0.001)
    #expect(UtcTimestamp.date(from: "2026-10-13T05:55:29Z") == nil)
    #expect(throws: DecodingError.self) { try JSONDecoder.utcTimestamps.decode([Date].self, from: Data(#"["2026-10-13T05:55:29Z"]"#.utf8)) }
    let almostNext = Date(timeIntervalSince1970: 1_800_000_000.9996)
    #expect(UtcTimestamp.string(from: almostNext) == "2027-01-15T08:00:00.999Z")
    #expect(GitTime(secondsSince1970: 1_791_870_929).iso8601 == "2026-10-13T05:55:29Z")
    #expect(OsTime(date).iso8601 == "2026-10-13T05:55:29Z")
  }

  @Test func aMillisecondResolutionOrdersByTimeAgainstAWholeSecondOne() {
    var store = ConflictResolutionStore()
    store.put(ConflictResolutionRecord(objectPath: "tasks/a.toml", field: "title", resolvedValue: "older", decision: "keepRemote", deviceId: "Z", at: "2026-06-15T10:00:00.000Z"), forKey: "k")
    store.put(ConflictResolutionRecord(objectPath: "tasks/a.toml", field: "title", resolvedValue: "newer", decision: "keepRemote", deviceId: "A", at: "2026-06-15T10:00:00.500Z"), forKey: "k")
    #expect(store.record(forKey: "k")?.resolvedValue == "newer")
  }

  @Test func conflictInboxReadsTheRenderersMillisecondEntries() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("utc-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root.appendingPathComponent(".poutine/sync"), withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let entry = """
    [{"id":"local-save_x","objectPath":"task/x.toml","objectType":"task","device":"This device","autoMergedFields":[],"pendingFields":["name"],"lifecycle":"temporary","detectedAt":"2026-10-13T05:55:29.123Z"}]
    """
    try VaultFileAccess.replace(entry, at: root.appendingPathComponent(".poutine/sync/conflict-inbox.json"))
    let entries = try await ConflictInboxManager(repoPath: root).list()
    #expect(abs((entries.first?.detectedAt ?? .distantPast).timeIntervalSince1970 - 1_791_870_929.123) < 0.001)
  }
}

private extension JSONDecoder {
  static var utcTimestamps: JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
    return decoder
  }
}
