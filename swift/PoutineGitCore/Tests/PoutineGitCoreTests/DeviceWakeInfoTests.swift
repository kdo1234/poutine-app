import Foundation
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

/// L2: a device tells its paired peers how to wake it — the iPhone its APNs device
/// token, an Ethernet Mac its MAC addresses (Wake-on-LAN). The info rides inside the
/// signed heads summary, covered by its signature (PROD-2: no separate, optional
/// wake signature), is sanitized, and is persisted per paired device in the trust store.
@Suite(.serialized) struct DeviceWakeInfoSuite {
  init() { TestJSRuntime.install() }

  private static let token = String(repeating: "ab", count: 32)

  @Test func wakeInfoIsAuthenticatedBySignature() throws {
    let key = P256.Signing.PrivateKey()
    var summary = SyncHeadSummary(repoId: "vault", deviceId: "A", deviceName: "iPhone", heads: ["refs/heads/main": "abc"])
    summary.wake = DeviceWakeInfo(apnsToken: Self.token, apnsTopic: "app.poutine.ios", apnsEnvironment: "development")
    let signed = try summary.signed(with: key, recipientKeyId: "B")

    try signed.validateSignature(publicKey: key.publicKey)
    #expect(signed.authenticatedWake(publicKey: key.publicKey)?.apnsToken == Self.token)

    // A forged token under the original signature fails the heads signature itself.
    var forged = signed
    forged.wake?.apnsToken = String(repeating: "cd", count: 32)
    #expect(throws: SyncProtocolError.invalidSignature) { try forged.validateSignature(publicKey: key.publicKey) }
    #expect(forged.authenticatedWake(publicKey: key.publicKey) == nil)

    // Someone else's key never authenticates it.
    #expect(signed.authenticatedWake(publicKey: P256.Signing.PrivateKey().publicKey) == nil)

    // Wake info injected into heads signed without it, or a stripped one, breaks the signature.
    var injected = try SyncHeadSummary(repoId: "vault", deviceId: "A", heads: [:]).signed(with: key, recipientKeyId: "B")
    injected.wake = DeviceWakeInfo(apnsToken: Self.token)
    #expect(throws: SyncProtocolError.invalidSignature) { try injected.validateSignature(publicKey: key.publicKey) }
    #expect(injected.authenticatedWake(publicKey: key.publicKey) == nil)
    var stripped = signed
    stripped.wake = nil
    #expect(throws: SyncProtocolError.invalidSignature) { try stripped.validateSignature(publicKey: key.publicKey) }
  }

  /// PROD-2: vaultId and wake are signed and their keys are required (null when absent).
  @Test func headsWithoutWakeOrVaultIdSendExplicitNullsAndMessagesMissingThemAreRefused() throws {
    let key = P256.Signing.PrivateKey()
    let signed = try SyncHeadSummary(repoId: "vault", deviceId: "A", heads: [:]).signed(with: key, recipientKeyId: "B")
    let data = try JSONEncoder().encode(signed)
    let object = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(object["wake"] is NSNull)
    #expect(object["vaultId"] is NSNull)
    #expect(object["wakeSignature"] == nil)
    let decoded = try JSONDecoder().decode(SyncHeadSummary.self, from: data)
    try decoded.validateSignature(publicKey: key.publicKey)
    #expect(decoded.authenticatedWake(publicKey: key.publicKey) == nil)

    for missing in ["vaultId", "wake", "deviceName", "platform", "timeZone"] {
      var legacy = object
      legacy.removeValue(forKey: missing)
      let legacyData = try JSONSerialization.data(withJSONObject: legacy)
      #expect(throws: DecodingError.self, "\(missing)") { try JSONDecoder().decode(SyncHeadSummary.self, from: legacyData) }
    }
  }

  /// RD-5: the sender's platform is signed, so a peer cannot be passed off as a Mac.
  @Test func platformIsSigned() throws {
    let key = P256.Signing.PrivateKey()
    let signed = try SyncHeadSummary(repoId: "vault", deviceId: "A", heads: [:], platform: .ios).signed(with: key, recipientKeyId: "B")
    try signed.validateSignature(publicKey: key.publicKey)
    let decoded = try JSONDecoder().decode(SyncHeadSummary.self, from: JSONEncoder().encode(signed))
    #expect(decoded.platform == .ios)
    var swapped = signed
    swapped.platform = .mac
    #expect(throws: SyncProtocolError.invalidSignature) { try swapped.validateSignature(publicKey: key.publicKey) }
  }

  /// The sender's IANA zone is signed, so a peer cannot be labeled as running in another zone.
  @Test func timeZoneIsSigned() throws {
    let key = P256.Signing.PrivateKey()
    let signed = try SyncHeadSummary(repoId: "vault", deviceId: "A", heads: [:], timeZone: "America/Toronto").signed(with: key, recipientKeyId: "B")
    try signed.validateSignature(publicKey: key.publicKey)
    let decoded = try JSONDecoder().decode(SyncHeadSummary.self, from: JSONEncoder().encode(signed))
    #expect(decoded.timeZone == "America/Toronto")
    var swapped = signed
    swapped.timeZone = "Europe/London"
    #expect(throws: SyncProtocolError.invalidSignature) { try swapped.validateSignature(publicKey: key.publicKey) }
  }

  /// Nil keeps the stored zone, an unknown id does not clear it, and a valid id is stored as
  /// `TimeZone` spells it. An unknown id already in the trust file is dropped on decode.
  @Test func trustStoreKeepsZoneUnlessTheHeadsNameARealOne() throws {
    var store = PairingTrustStore()
    store.pair(deviceId: "A", deviceName: "Studio Mac", publicKey: Data([1]), keyAgreementPublicKey: Data([2]), keyId: "k")
    let seen = Date(timeIntervalSince1970: 1_800_000_000)
    #expect(store.recordSeen(deviceId: "A", platform: .mac, timeZone: "America/Toronto", at: seen) == true)
    #expect(store.devices["A"]?.timeZone == "America/Toronto")
    #expect(store.recordSeen(deviceId: "A", platform: .mac, timeZone: nil, at: seen) == false)
    #expect(store.devices["A"]?.timeZone == "America/Toronto")
    #expect(store.recordSeen(deviceId: "A", platform: .mac, timeZone: "Not/AZone", at: seen) == false)
    #expect(store.devices["A"]?.timeZone == "America/Toronto")
    #expect(store.recordSeen(deviceId: "A", platform: .mac, timeZone: "Europe/London", at: seen) == true)
    #expect(store.devices["A"]?.timeZone == TimeZone(identifier: "Europe/London")?.identifier)

    let decoded = try JSONDecoder().decode(PairingTrustStore.self, from: JSONEncoder().encode(store))
    #expect(decoded.devices["A"]?.timeZone == "Europe/London")

    var json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(store)) as? [String: Any])
    var devices = try #require(json["devices"] as? [String: Any])
    var device = try #require(devices["A"] as? [String: Any])
    device["timeZone"] = "Not/AZone"
    devices["A"] = device
    json["devices"] = devices
    let dropped = try JSONDecoder().decode(PairingTrustStore.self, from: JSONSerialization.data(withJSONObject: json))
    #expect(dropped.devices["A"]?.timeZone == nil)
  }

  /// RD-5: the trust store keeps an active peer's platform and when it was last seen, and
  /// moves "last seen" at most once per `lastSeenResolution` (no write per sync).
  @Test func trustStoreRecordsPlatformAndLastSeenForActiveDevicesOnly() throws {
    var store = PairingTrustStore()
    store.pair(deviceId: "A", deviceName: "Studio Mac", publicKey: Data([1]), keyAgreementPublicKey: Data([2]), keyId: "k")
    let seen = Date(timeIntervalSince1970: 1_800_000_000)
    #expect(store.recordSeen(deviceId: "A", platform: .mac, at: seen) == true)
    #expect(store.recordSeen(deviceId: "A", platform: .mac, at: seen.addingTimeInterval(60)) == false)
    #expect(store.devices["A"]?.lastSeenAt == seen)
    let later = seen.addingTimeInterval(PairingTrustStore.lastSeenResolution)
    #expect(store.recordSeen(deviceId: "A", platform: .mac, at: later) == true)
    #expect(store.devices["A"]?.lastSeenAt == later)
    #expect(store.recordSeen(deviceId: "A", platform: .ios, at: later) == true)
    #expect(store.devices["A"]?.platform == .ios)
    #expect(store.recordSeen(deviceId: "ghost", platform: .mac, at: later) == false)

    let decoded = try JSONDecoder().decode(PairingTrustStore.self, from: JSONEncoder().encode(store))
    #expect(decoded.devices["A"]?.platform == .ios)
    #expect(decoded.devices["A"]?.lastSeenAt == later)

    store.revoke(deviceId: "A")
    #expect(store.recordSeen(deviceId: "A", platform: .mac, at: later.addingTimeInterval(7200)) == false)
  }

  @Test func vaultIdIsSigned() throws {
    let key = P256.Signing.PrivateKey()
    let signed = try SyncHeadSummary(repoId: "vault", deviceId: "A", heads: [:], vaultId: "vault_aaaaaaaaaaaa").signed(with: key, recipientKeyId: "B")
    try signed.validateSignature(publicKey: key.publicKey)
    var swapped = signed
    swapped.vaultId = "vault_bbbbbbbbbbbb"
    #expect(throws: SyncProtocolError.invalidSignature) { try swapped.validateSignature(publicKey: key.publicKey) }
    var dropped = signed
    dropped.vaultId = nil
    #expect(throws: SyncProtocolError.invalidSignature) { try dropped.validateSignature(publicKey: key.publicKey) }
  }

  @Test func wakeInfoIsSanitized() {
    let info = DeviceWakeInfo(
      apnsToken: "not hex!",
      apnsTopic: "app.poutine.ios\n",
      apnsEnvironment: "staging",
      ethernetMACs: ["AA:BB:CC:DD:EE:FF", "aa-bb-cc-dd-ee-01", "zz:zz", "00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff"]
    ).sanitized()
    #expect(info?.apnsToken == nil)
    #expect(info?.apnsTopic == nil)
    #expect(info?.apnsEnvironment == nil)
    #expect(info?.ethernetMACs == ["aa:bb:cc:dd:ee:ff", "aa:bb:cc:dd:ee:01"])
    #expect(DeviceWakeInfo(ethernetMACs: ["nope"]).sanitized() == nil)
    let push = DeviceWakeInfo(apnsToken: Self.token.uppercased(), apnsTopic: "app.poutine.ios", apnsEnvironment: "production").sanitized()
    #expect(push?.apnsToken == Self.token)
    #expect(push?.apnsEnvironment == "production")
  }

  @Test func trustStoreRecordsWakeInfoForActiveDevicesOnly() throws {
    var store = PairingTrustStore()
    store.pair(deviceId: "A", deviceName: "iPhone", publicKey: Data([1]), keyAgreementPublicKey: Data([2]), keyId: "k")
    let info = DeviceWakeInfo(apnsToken: Self.token, apnsTopic: "app.poutine.ios", apnsEnvironment: "development")
    #expect(store.setWakeInfo(deviceId: "A", info) == true)
    #expect(store.setWakeInfo(deviceId: "A", info) == false) // unchanged
    #expect(store.setWakeInfo(deviceId: "ghost", info) == false)
    #expect(store.devices["A"]?.wake == info)

    // Round-trips through the persisted encoding; a store written before L2 still decodes.
    let decoded = try JSONDecoder().decode(PairingTrustStore.self, from: JSONEncoder().encode(store))
    #expect(decoded.devices["A"]?.wake == info)
    var legacy = store
    legacy.devices["A"]?.wake = nil
    let legacyJSON = try JSONEncoder().encode(legacy)
    #expect(try JSONDecoder().decode(PairingTrustStore.self, from: legacyJSON).devices["A"]?.wake == nil)

    store.revoke(deviceId: "A")
    #expect(store.setWakeInfo(deviceId: "A", DeviceWakeInfo(ethernetMACs: ["aa:bb:cc:dd:ee:ff"])) == false)
  }

  /// End to end over loopback: each side's sync heads carry its wake info; the engine
  /// persists the peer's authenticated info in its trust store and reports it.
  @Test func syncExchangesWakeInfoBothWays() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("wake-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = WakePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = WakePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("a.txt", "hello\n")

    let bPassive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp)
    bPassive.localWakeInfo = DeviceWakeInfo(ethernetMACs: ["aa:bb:cc:dd:ee:ff"])
    let receivedByB = WakeBox()
    bPassive.onPeerHeads = { id, facts in if let info = facts.wake { receivedByB.set(id, info) } }
    let port = try await bPassive.startListener()

    var trust = PairingTrustStore()
    _ = trust.applyProvenPairing(b.paired, keyId: "test")
    let trustStore = InMemoryTrustedDeviceStore(store: trust)
    let events = WakeBox()
    let aEngine = LanSyncEngine(
      localDeviceId: "A", localRepoId: "vault", deviceName: "A", port: 0,
      repository: a.repo, writeLock: NoopRepoWriteLock(), draftState: EmptyDraftState(),
      trustStore: trustStore,
      pairedPeersSync: { [b.paired] },
      signingPrivateKeyProvider: { a.signing }, keyAgreementPrivateKeyProvider: { a.agreement }, trustStoreSync: { PairingTrustStore() },
      loadSyncState: { PersistentSyncState(repoId: "vault", deviceId: "A") },
      drivesBackgroundSync: false, advertises: false,
      onEvent: { event in if case let .peerWakeInfo(id, info) = event { events.set(id, info) } }
    )
    aEngine.setLocalWakeInfo(DeviceWakeInfo(apnsToken: Self.token, apnsTopic: "app.poutine.ios", apnsEnvironment: "development"))
    try await aEngine.ensureStarted()
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: port, for: "B")
    await wakePoll(15) { aEngine.isPeerConnected("B") }

    var outcome = try await aEngine.sync(with: b.paired)
    var attempts = 1
    while outcome.result.status == .error && attempts < 4 {
      try? await Task.sleep(nanoseconds: 500_000_000)
      outcome = try await aEngine.sync(with: b.paired)
      attempts += 1
    }
    #expect(outcome.result.status == .complete)
    await wakePoll(5) { events.get("B") != nil }

    #expect(receivedByB.get("A")?.apnsToken == Self.token)
    #expect(events.get("B")?.ethernetMACs == ["aa:bb:cc:dd:ee:ff"])
    let storedB = try await trustStore.loadTrustStore().devices["B"]
    #expect(storedB?.wake?.ethernetMACs == ["aa:bb:cc:dd:ee:ff"])
    // The same write records the peer's platform and that it was just seen (RD-5).
    #expect(storedB?.platform == DevicePlatform.current)
    #expect(storedB?.lastSeenAt != nil)

    aEngine.stop(); bPassive.stop()
  }
}

private struct WakePeer: LanTestPeer {
  let repo: LanTestRepo
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let id: String
}

private final class WakeBox: Sendable {
  private let values = Mutex<[String: DeviceWakeInfo]>([:])
  func set(_ id: String, _ info: DeviceWakeInfo) { values.withLock { $0[id] = info } }
  func get(_ id: String) -> DeviceWakeInfo? { values.withLock { $0[id] } }
}

private func wakePoll(_ timeout: TimeInterval, _ cond: () -> Bool) async {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline { if cond() { return }; try? await Task.sleep(nanoseconds: 80_000_000) }
}
