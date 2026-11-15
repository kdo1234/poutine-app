import Foundation
import Network
import Testing
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore

// Vault-scoped sync (roadmap Theme 1.3): the durable vaultId from
// settings/settings.yaml is read by the Swift layer, advertised over Bonjour,
// and enforced in the sync handshake — a stamped device refuses a peer that
// presents no id, and two present ids that differ are refused.

struct VaultIdentityReaderTests {
  init() { installVaultIdentityRuntimeForTests() }

  @Test func parsesStampedVaultId() {
    let yaml = """
    format: poutine.settings.v1
    vaultId: vault_ab12cd34ef56
    createdAt: "2026-07-01T00:00:00Z"
    name: Personal
    systemPrompt: ""
    """
    #expect(VaultIdentity.parseVaultId(fromYaml: yaml) == "vault_ab12cd34ef56")
  }

  // Every other shape (quotes, empty values, nested and commented keys, comments, refused
  // YAML) is a case of shared/contracts/vault-identity/parser-cases.json (VaultIdentityContractTests).

  @Test func readsFromVaultRootAndToleratesMissingFile() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vid-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    // Missing file ⇒ nil.
    #expect(VaultIdentity.readVaultId(vaultRoot: tmp) == nil)
    let settingsDir = tmp.appendingPathComponent("settings")
    try FileManager.default.createDirectory(at: settingsDir, withIntermediateDirectories: true)
    try Data("format: poutine.settings.v1\nvaultId: vault_ondisk12345\nsystemPrompt: \"\"\n".utf8)
      .write(to: settingsDir.appendingPathComponent("settings.yaml"))
    #expect(VaultIdentity.readVaultId(vaultRoot: tmp) == "vault_ondisk12345")
    // Read empty or gone for a moment (a checkout writing it in place): still the vault's id.
    try Data().write(to: settingsDir.appendingPathComponent("settings.yaml"))
    #expect(VaultIdentity.readVaultId(vaultRoot: tmp) == "vault_ondisk12345")
    try FileManager.default.removeItem(at: settingsDir)
    #expect(VaultIdentity.readVaultId(vaultRoot: tmp) == "vault_ondisk12345")
  }

  @Test func theRecordedIdGoesOnlyWhenTheUserForgetsTheVault() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vid-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    try VaultIdentity.stamp(vaultRoot: tmp, vaultId: "vault_ondisk12345")
    try FileManager.default.removeItem(at: tmp.appendingPathComponent(VaultIdentity.settingsRelativePath))
    #expect(VaultIdentity.readVaultId(vaultRoot: tmp) == "vault_ondisk12345")
    try VaultIdentity.forget(vaultRoot: tmp)
    #expect(VaultIdentity.readVaultId(vaultRoot: tmp) == nil)
    try VaultIdentity.forget(vaultRoot: tmp)
  }

  @Test func stampReplacesOnlyTheVaultIdLine() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vidstamp-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let settingsDir = tmp.appendingPathComponent("settings")
    try FileManager.default.createDirectory(at: settingsDir, withIntermediateDirectories: true)
    let url = settingsDir.appendingPathComponent("settings.yaml")
    try Data("format: poutine.settings.v1\nvaultId: vault_old\nnested:\n  vaultId: keep\n".utf8).write(to: url)
    try VaultIdentity.stamp(vaultRoot: tmp, vaultId: "vault_new")
    #expect(try String(contentsOf: url, encoding: .utf8) == "format: poutine.settings.v1\nvaultId: vault_new\nnested:\n  vaultId: keep\n")
    // Unstamped file: the id is inserted.
    try Data("format: poutine.settings.v1\n".utf8).write(to: url)
    try VaultIdentity.stamp(vaultRoot: tmp, vaultId: "vault_new")
    #expect(VaultIdentity.readVaultId(vaultRoot: tmp) == "vault_new")
  }

  @Test func joinRuleMatrix() {
    let fresh = SyncHeadSummary(repoId: "r", deviceId: "d", heads: ["main": "a"])
    let established = SyncHeadSummary(repoId: "r", deviceId: "d", heads: ["main": "a", "refs/remotes/x/main": "b"])
    #expect(VaultJoinRule.decide(localVaultId: "v_a", localHeads: fresh, remoteVaultId: nil, remoteHeads: fresh) == .missingVaultId)
    #expect(VaultJoinRule.decide(localVaultId: "v_a", localHeads: fresh, remoteVaultId: "", remoteHeads: fresh) == .missingVaultId)
    #expect(VaultJoinRule.decide(localVaultId: nil, localHeads: fresh, remoteVaultId: nil, remoteHeads: fresh) == .proceed)
    #expect(VaultJoinRule.decide(localVaultId: nil, localHeads: established, remoteVaultId: "v_b", remoteHeads: fresh) == .adopt("v_b"))
    #expect(VaultJoinRule.decide(localVaultId: "v_a", localHeads: fresh, remoteVaultId: "v_b", remoteHeads: established) == .adopt("v_b"))
    #expect(VaultJoinRule.decide(localVaultId: "v_b", localHeads: fresh, remoteVaultId: "v_a", remoteHeads: fresh) == .adopt("v_a"))
    #expect(VaultJoinRule.decide(localVaultId: "v_a", localHeads: fresh, remoteVaultId: "v_b", remoteHeads: fresh) == .proceed)
    #expect(VaultJoinRule.decide(localVaultId: "v_a", localHeads: established, remoteVaultId: "v_b", remoteHeads: fresh) == .proceed)
    #expect(VaultJoinRule.decide(localVaultId: "v_a", localHeads: established, remoteVaultId: "v_b", remoteHeads: established) == .mismatch)
  }

  /// J4-1 (decision D1): a device adopts the peer's vault only while it holds no user objects.
  /// Established content that never synced is refused until the user chooses Join.
  @Test func joinRuleAsksBeforeMergingAVaultWithItsOwnObjects() {
    let fresh = SyncHeadSummary(repoId: "r", deviceId: "d", heads: ["main": "a"])
    let established = SyncHeadSummary(repoId: "r", deviceId: "d", heads: ["main": "a", "refs/remotes/x/main": "b"])
    let cases: [(local: String?, localHeads: SyncHeadSummary, remote: String, remoteHeads: SyncHeadSummary, objects: Bool, consent: Bool, expected: VaultJoinDecision)] = [
      ("v_a", fresh, "v_b", established, true, false, .needsConsent),
      ("v_a", fresh, "v_b", established, true, true, .adopt("v_b")),
      ("v_a", fresh, "v_b", established, false, false, .adopt("v_b")),
      (nil, established, "v_b", fresh, true, false, .needsConsent),
      ("v_b", fresh, "v_a", fresh, true, false, .needsConsent),
      ("v_a", fresh, "v_b", fresh, true, false, .proceed),
      ("v_a", established, "v_b", fresh, true, false, .proceed),
      ("v_a", established, "v_b", established, true, true, .mismatch),
      ("v_a", fresh, "v_a", fresh, true, false, .proceed),
    ]
    for item in cases {
      let decision = VaultJoinRule.decide(
        localVaultId: item.local, localHeads: item.localHeads, remoteVaultId: item.remote, remoteHeads: item.remoteHeads,
        localHasUserObjects: item.objects, joinConsented: item.consent
      )
      #expect(decision == item.expected, "\(item)")
    }
  }

  @Test func userObjectsAreKindFolderFilesExceptSystemObjects() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-objects-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let files: [(path: String, text: String, isUserObject: Bool)] = [
      ("settings/settings.yaml", "format: poutine.settings.v1\nvaultId: vault_a\n", false),
      ("project/project_inbox.toml", "format = \"poutine.project.v1\"\nid = \"project_inbox\"\nsystem = true\n", false),
      ("note/.DS_Store", "", false),
      ("note/note_a.md", "+++\nid = \"note_a\"\n+++\nHello\n", true),
    ]
    for file in files {
      #expect(!VaultJoinRule.hasUserObjects(vaultRoot: root))
      try FileManager.default.createDirectory(at: root.appendingPathComponent(file.path).deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data(file.text.utf8).write(to: root.appendingPathComponent(file.path))
      #expect(VaultJoinRule.hasUserObjects(vaultRoot: root) == file.isUserObject, "\(file.path)")
    }
  }

  @Test func aVaultWithOnlyAChatHasUserObjects() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("vault-chat-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root.appendingPathComponent("chat"), withIntermediateDirectories: true)
    #expect(!VaultJoinRule.hasUserObjects(vaultRoot: root))
    try Data("{}".utf8).write(to: root.appendingPathComponent("chat/chat_260101_000000_abcd.json"))
    #expect(VaultJoinRule.hasUserObjects(vaultRoot: root))
  }
}

/// Y1 vault-format sync gate: refuse (never convert) and name the device that is behind.
struct VaultFormatGateTests {
  @Test func refusesAMergeWhoseIncomingMarkerAsksForMore() throws {
    let current = Data(#"{"format":"\#(VaultFormatContract.format)"}"#.utf8)
    try VaultFormatGate.checkMerge(localMarker: nil, incomingMarker: current, appVersion: "0.1.0")
    try VaultFormatGate.checkMerge(localMarker: nil, incomingMarker: nil, appVersion: "0.1.0")
    #expect(throws: VaultFormatUpdateRequired(requirements: ["poutine.vaultFormat.v99"])) {
      try VaultFormatGate.checkMerge(localMarker: current, incomingMarker: Data(#"{"format":"poutine.vaultFormat.v99"}"#.utf8), appVersion: "0.1.0")
    }
    #expect(throws: VaultFormatUpdateRequired(requirements: ["app 9.0.0"])) {
      try VaultFormatGate.checkMerge(localMarker: nil, incomingMarker: Data(#"{"format":"\#(VaultFormatContract.format)","minAppVersion":"9.0.0"}"#.utf8), appVersion: "0.1.0")
    }
    let refusal = VaultFormatUpdateRequired(requirements: ["poutine.vaultFormat.v99"]).naming("Alex's iPad")
    #expect(refusal.errorDescription == "Update Poutine on Alex's iPad. This vault needs a newer version (poutine.vaultFormat.v99).")
  }

  @Test func stampsOnlyWhatTheVaultDoesNotAlreadySay() {
    #expect(VaultFormatGate.stampedMarker(nil) == (VaultFormatContract.minAppVersion == nil ? nil : PoutineVaultFormatMarker(minAppVersion: VaultFormatContract.minAppVersion)))
    let paper = PoutineVaultFormatMarker(requiredFormats: ["poutine.paperInk.v2"])
    var stampedPaper = paper
    stampedPaper.minAppVersion = VaultFormatContract.minAppVersion
    #expect(VaultFormatGate.stampedMarker(paper) == (VaultFormatContract.minAppVersion == nil ? nil : stampedPaper))
    let ahead = PoutineVaultFormatMarker(minAppVersion: "99.0.0")
    #expect(VaultFormatGate.stampedMarker(ahead) == nil)
  }

  @Test func lanProtocolRefusalNamesTheDeviceThatIsBehind() {
    let local = VaultFormatContract.lanProtocolVersion
    #expect(VaultFormatGate.lanProtocolRefusal(peer: local, peerName: "iPad") == nil)
    #expect(VaultFormatGate.lanProtocolRefusal(peer: "0", peerName: "iPad", local: "1")?.errorDescription?.hasPrefix("Update Poutine on iPad.") == true)
    #expect(VaultFormatGate.lanProtocolRefusal(peer: "", peerName: "iPad", local: "1")?.deviceName == "iPad")
    #expect(VaultFormatGate.lanProtocolRefusal(peer: "2", peerName: "iPad", local: "1")?.errorDescription?.hasPrefix("Update Poutine on this device.") == true)
  }
}

struct VaultIdWireTests {
  /// PROD-2: a heads message without the vaultId key (an old peer's) is refused, and a
  /// nil vaultId goes on the wire as an explicit null.
  @Test func headsWithoutTheVaultIdKeyAreRefused() throws {
    let key = P256.Signing.PrivateKey()
    let signed = try SyncHeadSummary(repoId: "vault", deviceId: "A", heads: ["main": "abc"]).signed(with: key, recipientKeyId: "B")
    var json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(signed)) as? [String: Any])
    #expect(json["vaultId"] is NSNull)
    let decoded = try JSONDecoder().decode(SyncHeadSummary.self, from: JSONSerialization.data(withJSONObject: json))
    #expect(decoded.vaultId == nil)
    try decoded.validateSignature(publicKey: key.publicKey)
    json.removeValue(forKey: "vaultId")
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(SyncHeadSummary.self, from: JSONSerialization.data(withJSONObject: json)) }
  }

  /// The vaultId is part of the signed payload: changing or nulling it on the wire breaks the signature.
  @Test func vaultIdIsPartOfTheSignedPayload() throws {
    let key = P256.Signing.PrivateKey()
    let signed = try SyncHeadSummary(repoId: "vault", deviceId: "A", heads: ["main": "abc"], vaultId: "vault_new123").signed(with: key, recipientKeyId: "B")
    var json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(signed)) as? [String: Any])
    #expect(json["vaultId"] as? String == "vault_new123")
    json["vaultId"] = NSNull()
    let decoded = try JSONDecoder().decode(SyncHeadSummary.self, from: JSONSerialization.data(withJSONObject: json))
    #expect(throws: SyncProtocolError.invalidSignature) { try decoded.validateSignature(publicKey: key.publicKey) }
  }
}

private struct FixedHeads: SyncHeadProvider {
  let summary: SyncHeadSummary
  func readLocalRefs() async throws -> SyncHeadSummary { summary }
}

/// A new device that adopts the peer's vault id re-advertises at once: the TXT tag's vault
/// half hashes the vault id, so waiting for the next tag epoch (up to 15 minutes) left the
/// vault's other devices routing to a stale instance.
@Suite(.serialized) struct VaultAdoptReadvertiseTests {
  init() { installVaultIdentityRuntimeForTests() }

  let mac = LanTestIdentity(id: "mac")
  let phone = LanTestIdentity(id: "phone")

  private func transport(_ local: LanTestIdentity, trusts peer: LanTestIdentity, tmp: URL, heads: SyncHeadSummary,
                         vaultRoot: URL? = nil, vaultId: String? = nil) -> LanTcpSyncTransport {
    LanTcpSyncTransport(
      configuration: .init(requestTimeoutSeconds: 4, waitClock: .eventsOnly()),
      bundleDirectory: tmp.appendingPathComponent("\(local.id)-in"),
      nonceStore: lanTestNonceStore(),
      localRepoId: "vault", localVaultId: vaultId, vaultRoot: vaultRoot, localDeviceId: local.id,
      headProvider: FixedHeads(summary: heads),
      pairedPeerProvider: { $0 == peer.id ? peer.paired : nil },
      writeLock: NoopRepoWriteLock(),
      sessionSecurity: local.sessionSecurity(trusting: [peer]),
      signingPrivateKeyProvider: { local.signing },
      keyAgreementPrivateKeyProvider: { local.agreement }
    )
  }

  @Test func adoptingThePeersVaultIdReadvertises() async throws {
    // The phone answers, so it adopts the mac's id before it replies. A stamped
    // device refuses a peer that still presents no id, which is why the phone
    // cannot dial first and adopt.
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vault-adopt-\(UUID().uuidString)")
    let phoneVault = tmp.appendingPathComponent("phone-vault")
    try FileManager.default.createDirectory(at: phoneVault, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let phoneHeads = SyncHeadSummary(repoId: "vault", deviceId: phone.id, heads: ["main": "a", "refs/remotes/x/main": "b"])
    let server = transport(phone, trusts: mac, tmp: tmp, heads: phoneHeads, vaultRoot: phoneVault)
    let port = try await server.startListener()
    defer { server.stop() }
    let macHeads = SyncHeadSummary(repoId: "vault", deviceId: mac.id, heads: ["main": "a"])
    let client = transport(mac, trusts: phone, tmp: tmp, heads: macHeads, vaultId: "vault_mac")
    client.setEndpoint(host: "127.0.0.1", port: port, for: phone.id)
    defer { client.stop() }
    let remote = try await client.exchangeHeads(macHeads, with: phone.paired)
    #expect(remote.vaultId == "vault_mac")
    #expect(VaultIdentity.readVaultId(vaultRoot: phoneVault) == "vault_mac")
    #expect(await waitUntil(5) { server.advertisementRepublishes == 1 })
  }

  /// L31: `pv` is signed in the heads. A peer dialed by address, whose unsigned Bonjour record was
  /// never read, is still refused when its heads carry another LAN protocol version.
  @Test func aPeerWhoseSignedHeadsCarryAnotherProtocolVersionIsRefused() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("heads-pv-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let phoneHeads = SyncHeadSummary(repoId: "vault", deviceId: phone.id, heads: ["main": "a"], protocolVersion: "0")
    let server = transport(phone, trusts: mac, tmp: tmp, heads: phoneHeads)
    let port = try await server.startListener()
    defer { server.stop() }
    let macHeads = SyncHeadSummary(repoId: "vault", deviceId: mac.id, heads: ["main": "a"])
    let client = transport(mac, trusts: phone, tmp: tmp, heads: macHeads)
    client.setEndpoint(host: "127.0.0.1", port: port, for: phone.id)
    defer { client.stop() }
    await #expect(throws: VaultFormatUpdateRequired.self) { _ = try await client.exchangeHeads(macHeads, with: phone.paired) }
  }

  /// VAULT-ID-WINDOW (FLAKE-AE): a sync's checkout wrote settings/settings.yaml in place, so
  /// for a moment it read empty, and a handshake landing then read no id and adopted the peer's
  /// vault. A joined vault keeps the id it was stamped with through that moment: a peer of
  /// another vault is refused, and nothing is stamped over the settings file.
  @Test func aJoinedVaultWhoseSettingsReadEmptyMidCheckoutRefusesAnotherVault() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vault-window-\(UUID().uuidString)")
    let phoneVault = tmp.appendingPathComponent("phone-vault")
    try FileManager.default.createDirectory(at: phoneVault, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    try VaultIdentity.stamp(vaultRoot: phoneVault, vaultId: "vault_joined000001")
    let settings = phoneVault.appendingPathComponent(VaultIdentity.settingsRelativePath)
    try Data().write(to: settings)
    let phoneHeads = SyncHeadSummary(repoId: "vault", deviceId: phone.id, heads: ["main": "a", "refs/remotes/x/main": "b"])
    let server = transport(phone, trusts: mac, tmp: tmp, heads: phoneHeads, vaultRoot: phoneVault)
    let port = try await server.startListener()
    defer { server.stop() }
    let macHeads = SyncHeadSummary(repoId: "vault", deviceId: mac.id, heads: ["main": "c", "refs/remotes/y/main": "d"])
    let client = transport(mac, trusts: phone, tmp: tmp, heads: macHeads, vaultId: "vault_other0000001")
    client.setEndpoint(host: "127.0.0.1", port: port, for: phone.id)
    defer { client.stop() }
    await #expect(throws: (any Error).self) { try await client.exchangeHeads(macHeads, with: phone.paired) }
    #expect(try Data(contentsOf: settings).isEmpty, "the handshake stamped the peer's vault id")
    #expect(VaultIdentity.readVaultId(vaultRoot: phoneVault) == "vault_joined000001")
  }
}
