import Foundation
import Testing
@testable import PoutineSyncCore

@Suite struct LanSyncEventCanonicalTests {
  @Test func transportStartedUsesCanonicalKind() {
    let event = LanSyncEventCanonical.encode(.transportStarted(message: nil))
    #expect(event?.kind == "sync_transport_started")
    #expect(event?.message == "LAN sync transport started.")
  }

  @Test func deviceLostIsNoLongerDropped() {
    // Regression: the old iOS path emitted "device_lost" but Capacitor had no listener for it,
    // so device-loss was silently lost. The canonical encoder emits the proper kind + device.
    let event = LanSyncEventCanonical.encode(.deviceLost(deviceId: "peer-1"))
    #expect(event?.kind == "device_lost")
    #expect(event?.device?.id == "peer-1")
  }

  @Test func peerConnectedCarriesDirectionAndMessage() {
    let inbound = LanSyncEventCanonical.encode(.peerConnected(deviceId: "mac", inbound: true, message: nil))
    #expect(inbound?.kind == "sync_peer_connected")
    #expect(inbound?.direction == "inbound")
    #expect(inbound?.message == "Connected to mac.")
    let outbound = LanSyncEventCanonical.encode(.peerConnected(deviceId: "mac", inbound: false, message: nil))
    #expect(outbound?.direction == "outbound")
  }

  @Test func syncPeerFoundMessage() {
    let event = LanSyncEventCanonical.encode(.syncPeerFound(deviceId: "mac", name: "Mac"))
    #expect(event?.kind == "sync_peer_found")
    #expect(event?.message == "Mac is on the network.")
    #expect(event?.device?.name == "Mac")
  }

  /// iOS multi-vault runtime (M1): a mounted vault's own engine tags its repo-scoped events
  /// with the vault's repoPath + vaultId so the renderer routes them to that vault's runtime;
  /// device-level events (pairing, discovery) stay untagged for every vault's UI.
  @Test func vaultTagsOnlyRepoScopedEvents() throws {
    let completed = LanSyncEventCanonical.encode(.syncCompleted(
      result: SyncResult(status: .complete), device: PairedDevice(id: "mac", name: "Mac"),
      changedPaths: [SyncChangedPath(path: "task/a.md", status: "M")], passive: true))
    let tagged = try #require(completed).tagged(repoPath: "/vaults/Home", vaultId: "vault_home")
    #expect(tagged.repoPath == "/vaults/Home" && tagged.vaultId == "vault_home")
    #expect(tagged.asJSONObject()["repoPath"] as? String == "/vaults/Home")
    #expect(tagged.asJSONObject()["vaultId"] as? String == "vault_home")
    let found = try #require(LanSyncEventCanonical.encode(.deviceLost(deviceId: "mac"))).tagged(repoPath: "/vaults/Home", vaultId: "vault_home")
    #expect(found.repoPath == nil && found.vaultId == nil)
    #expect(CanonicalSyncEvent.isDeviceLevel("paired") && !CanonicalSyncEvent.isDeviceLevel("sync_complete"))
    // Untagged events encode no repo keys at all (the primary vault's single engine).
    #expect(try #require(completed).asJSONObject()["repoPath"] == nil)
  }

  @Test func headsChangedMapsToHeads() {
    let event = LanSyncEventCanonical.encode(.headsChanged(deviceId: "mac"))
    #expect(event?.kind == "heads")
    #expect(event?.device?.id == "mac")
  }

  @Test func selfDiscoveredIsAProgressLine() {
    #expect(LanSyncEventCanonical.encode(.selfDiscovered)?.kind == "progress")
  }

  /// Z13: the renderer shows a Local Network denial as the permission's notice by its code.
  @Test func localNetworkDeniedIsATransportErrorWithThePermissionCode() {
    let event = LanSyncEventCanonical.encode(.localNetworkDenied)
    #expect(event?.kind == "sync_transport_error")
    #expect(event?.errorCode == "permission-local-network")
    #expect(event?.message?.hasPrefix("Local Network access is off for Poutine.") == true)
  }

  /// W1: failure events carry their class; other events carry none.
  @Test func failureEventsCarryTheirErrorClass() {
    let transport = LanSyncEventCanonical.encode(.transportError(message: "Refused.", deviceId: "mac", errorClass: .security))
    #expect(transport?.errorClass == .security)
    #expect(transport?.asJSONObject()["errorClass"] as? String == "security")
    #expect(LanSyncEventCanonical.encode(.localNetworkDenied)?.errorClass == .other)
    #expect(LanSyncEventCanonical.encode(.pairingExpired(sessionId: "s1"))?.errorClass == .pairing)
    let failed = LanSyncEventCanonical.encode(.syncCompleted(
      result: .failure(SyncProtocolError.timedOut), device: nil, changedPaths: nil, passive: false))
    #expect(failed?.errorClass == .transient)
    let conflicted = LanSyncEventCanonical.encode(.syncCompleted(result: SyncResult(status: .conflict), device: nil, changedPaths: [], passive: false))
    #expect(conflicted?.errorClass == .conflict)
    let completed = LanSyncEventCanonical.encode(.syncCompleted(result: SyncResult(status: .complete), device: nil, changedPaths: [], passive: false))
    #expect(completed?.errorClass == nil && completed?.asJSONObject()["errorClass"] == nil)
    #expect(LanSyncEventCanonical.encode(.deviceLost(deviceId: "mac"))?.errorClass == nil)
  }

  /// SYNC-CLASS-2: a pairing advertise failure is a pairing-class transport error marked
  /// `advertiseFailure` (the renderer ends the pairing session); another pairing error is not.
  @Test func advertiseFailureIsAMarkedPairingTransportError() {
    let failed = LanSyncEventCanonical.encode(.advertiseFailed(message: "Cannot advertise over Bonjour."))
    #expect(failed?.kind == "sync_transport_error" && failed?.errorClass == .pairing)
    #expect(failed?.asJSONObject()["advertiseFailure"] as? Bool == true)
    let wrongCode = LanSyncEventCanonical.encode(.transportError(message: "Wrong pairing codes.", deviceId: nil, errorClass: .pairing))
    #expect(wrongCode?.advertiseFailure == nil && wrongCode?.asJSONObject()["advertiseFailure"] == nil)
  }

  /// SYNC-CLASS-2: a heads-only push says so on its sync_complete; a real sync does not, and the
  /// flag is this device's own reading, never in a SyncResult on the wire.
  @Test func headsOnlyPushIsMarkedOnSyncComplete() throws {
    let pushed = LanSyncEventCanonical.encode(.syncCompleted(
      result: SyncResult(status: .complete, headsOnly: true), device: nil, changedPaths: [], passive: false))
    #expect(pushed?.asJSONObject()["headsOnly"] as? Bool == true)
    let synced = LanSyncEventCanonical.encode(.syncCompleted(result: SyncResult(status: .complete), device: nil, changedPaths: [], passive: false))
    #expect(synced?.headsOnly == nil && synced?.asJSONObject()["headsOnly"] == nil)
    let wire = try JSONEncoder().encode(SyncResult(status: .complete, headsOnly: true))
    #expect(!String(decoding: wire, as: UTF8.self).contains("headsOnly"))
    #expect(try JSONDecoder().decode(SyncResult.self, from: wire).headsOnly == false)
  }

  @Test func progressFreeFormMessage() {
    let event = LanSyncEventCanonical.encode(.progress(status: nil, message: "Re-armed.", deviceId: nil, deviceName: nil))
    #expect(event?.kind == "progress")
    #expect(event?.message == "Re-armed.")
  }

  /// The renderer moves the vault's device-local settings to the id it took (src/domain/vaultIdAdoption.ts):
  /// the joined event carries both ids through the tag, which keeps the routing vaultId as it is.
  @Test func joinedVaultJoinCarriesTheAdoption() throws {
    let device = PairedDevice(id: "mac", name: "Mac")
    let joined = try #require(LanSyncEventCanonical.encode(.vaultJoin(
      device: device, outcome: .joined, adoption: VaultIdAdoption(previousVaultId: "vault_mine", vaultId: "vault_peer"))))
      .tagged(repoPath: "/vaults/Home", vaultId: "vault_mine")
    let json = joined.asJSONObject()
    #expect(json["errorCode"] as? String == "joined")
    #expect(json["vaultIdAdoption"] as? [String: String] == ["previousVaultId": "vault_mine", "vaultId": "vault_peer"])
    let asked = try #require(LanSyncEventCanonical.encode(.vaultJoin(device: device, outcome: .needsConsent, adoption: nil))).asJSONObject()
    #expect(asked["vaultIdAdoption"] == nil)
  }

  @Test func jsonObjectOmitsNilFieldsAndNestsDevice() throws {
    let json = try #require(LanSyncEventCanonical.encode(.headsChanged(deviceId: "mac"))).asJSONObject()
    #expect(json["kind"] as? String == "heads")
    #expect(json["message"] == nil) // nil optional omitted
    #expect((json["device"] as? [String: Any])?["id"] as? String == "mac")
  }
}
